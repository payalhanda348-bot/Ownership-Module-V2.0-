// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AuthorityRoot} from "./AuthorityRoot.sol";
import {ICore, IRights, Scopes, Flags} from "./Common.sol";

/// @title ARCOS Ownership Module V1.7: Domain B, Agreements and Relationships (TEST DEPLOYMENT ONLY, not audited)
/// @notice Rental, custody and delegation. Runs the same Authority Root path as the token contract.
///         It can read ownership but never write it, so an agreement can never change an owner.
///
/// USE and POSSESSION are different things.
///   Rental     gives USE of the token, for a fee REFERENCE (money is settled outside the module). Exclusive rentals
///              are alone; non-exclusive rentals can run side by side. Exclusive and non-exclusive never mix.
///   Custody    gives POSSESSION only (safekeeping, no money, no use). At most one live custody. It does not stop a rental.
///   Delegation lets a party act within a named scope. Its authority is re-read at use under its declared policy.
contract ARCOSAgreements is AuthorityRoot {
    enum Kind { Rental, Custody, Delegation }
    enum Policy { Lapse, Survive }
    enum EndBy { Owner, Party, Either }
    enum Benefit { Owner, Party }
    enum Purpose { Safekeeping }   // money matters (loan security, escrow) are outside the ownership module

    struct NewAgreement {
        address party;
        bytes32 scope;            // named action (or what is rented)
        uint64 until;             // unix time, 0 = no end
        bytes32 feeRef;           // rentals: fee or deposit reference, settled outside the module
        EndBy endBy;
        Benefit benefit;          // who receives airdrops and rewards while it is live
        bool follows;             // stays in force when the token changes hands (delegations never do)
        Policy policy;            // delegations only
        Purpose purpose;          // custody only
        uint256 valueCap;         // delegations: max value per action, 0 = none
        address counterparty;     // delegations: only with this counterparty, 0 = anyone
        bytes32 docRef;           // signed agreement (link or hash)
        bool needsAcceptance;     // starts pending until the other party accepts
        uint256 licence;          // 0 = none, else (index + 1) of a live licence this rests on
        bool nonExclusive;        // rentals only: may run side by side with other non-exclusive rentals
    }

    struct Agreement {
        Kind kind;
        address party;
        bytes32 scope;
        uint64 until;
        bool ended;
        bool accepted;
        EndBy endBy;
        Benefit benefit;
        bool follows;
        Policy policy;
        Purpose purpose;
        uint256 valueCap;
        address counterparty;
        bytes32 docRef;
        bytes32 feeRef;
        uint256 licence;
        bool nonExclusive;
        address[] delegators;     // the owners who approved it (delegations: their authority is re-read at use)
    }

    uint256 public constant MAX_AGREEMENTS = 32;      // pilot cap per token: keeps every loop bounded

    bytes32 public constant A_RENT     = keccak256("grantRental");
    bytes32 public constant A_CUSTODY  = keccak256("grantCustody");
    bytes32 public constant A_DELEGATE = keccak256("grantDelegation");
    bytes32 public constant A_EXTEND   = keccak256("extend");
    bytes32 public constant A_ACCEPT   = keccak256("accept");
    bytes32 public constant A_REVOKE   = keccak256("revoke");
    bytes32 public constant A_ACT      = keccak256("delegatedAction");

    ICore public immutable core;
    mapping(uint256 => Agreement[]) private agreements;
    mapping(uint256 => uint64) private vB;       // stored as an offset: the version reads vB + 1

    event AgreementEnded(uint256 indexed tokenId, uint256 index);        // ended because the token changed hands

    error WrongStage(uint8 stage);
    error IsSuspended();

    constructor(address core_) { core = ICore(core_); }

    function _one(address a) private pure returns (address[] memory r) { r = new address[](1); r[0] = a; }

    // ================================================================ public actions: all call the one root
    function grantRental(uint256 id, uint64[3] calldata v, NewAgreement calldata n) external {
        _execute(id, A_RENT, abi.encode(n), v, _one(msg.sender));
    }
    function grantCustody(uint256 id, uint64[3] calldata v, NewAgreement calldata n) external {
        _execute(id, A_CUSTODY, abi.encode(n), v, _one(msg.sender));
    }
    function grantDelegation(uint256 id, uint64[3] calldata v, NewAgreement calldata n) external {
        _execute(id, A_DELEGATE, abi.encode(n), v, _one(msg.sender));
    }
    function extend(uint256 id, uint64[3] calldata v, uint256 idx, uint64 extra) external {
        _execute(id, A_EXTEND, abi.encode(idx, extra), v, _one(msg.sender));
    }
    function accept(uint256 id, uint64[3] calldata v, uint256 idx) external {
        _execute(id, A_ACCEPT, abi.encode(idx), v, _one(msg.sender));
    }
    function revoke(uint256 id, uint64[3] calldata v, uint256 idx) external {
        _execute(id, A_REVOKE, abi.encode(idx), v, _one(msg.sender));
    }
    function actAsDelegate(uint256 id, uint64[3] calldata v, bytes32 scope, uint256 value, address counterparty) external {
        _execute(id, A_ACT, abi.encode(scope, value, counterparty), v, _one(msg.sender));
    }

    /// Joint approval for the owner-class actions here (signatures checked by the token contract).
    function executeJoint(
        uint256 id, bytes32 action, bytes calldata data, uint64[3] calldata v, uint256 deadline,
        address[] calldata signers, bytes[] calldata sigs
    ) external {
        if (!(action == A_RENT || action == A_CUSTODY || action == A_DELEGATE || action == A_EXTEND || action == A_REVOKE)) {
            revert NotAllowed("this action is not joint");
        }
        if (!core.verifyJoint(address(this), id, action, data, v, deadline, signers, sigs)) revert NotAllowed("the approvals are not valid");
        _execute(id, action, data, v, signers);
    }

    /// Called by the token contract when the token's holder changes: agreements that do not follow it end.
    function onHolderChanged(uint256 id) external returns (bool ended) {
        if (msg.sender != address(core)) revert NotAllowed("only the token");
        Agreement[] storage ag = agreements[id];
        for (uint256 i = 0; i < ag.length; i++) {
            if (!ag[i].ended && !ag[i].follows) {
                ag[i].ended = true;
                ended = true;
                emit AgreementEnded(id, i);
            }
        }
    }

    /// Raise B's version once, as part of a commit that wrote B from the token's side.
    function bump(uint256 id) external {
        if (msg.sender != address(core)) revert NotAllowed("only the token");
        vB[id] += 1;
    }

    // ================================================================ the hooks (Domain B rules)
    function _version(uint256 id, uint8 d) internal view override returns (uint64) {
        if (d == 0) return core.versionA(id);
        if (d == 1) return vB[id] + 1;
        return IRights(core.rights()).version(id);
    }
    function _versions(uint256 id) internal view override returns (uint64[3] memory v) {
        v[0] = core.versionA(id);
        v[1] = vB[id] + 1;
        v[2] = IRights(core.rights()).version(id);
    }
    function _bump(uint256 id, uint8) internal override { vB[id] += 1; }

    /// Accepting reads only B. Everything else reads A (authority) and B (what is already live), and C when it rests on a licence.
    function _reads(uint256, bytes32 a, bytes memory data) internal pure override returns (uint8 r) {
        if (a == A_ACCEPT) return DB;
        r = DA | DB;
        if (a == A_RENT || a == A_DELEGATE) {
            if (abi.decode(data, (NewAgreement)).licence != 0) r |= DC;
        }
    }

    function _sum(uint256 id, address[] memory ap) internal view returns (uint16 s) {
        uint256 t;
        for (uint256 i = 0; i < ap.length; i++) {
            for (uint256 j = 0; j < i; j++) if (ap[i] == ap[j]) revert NotAllowed("the same approver is listed twice");
            t += core.sharesOf(id, ap[i]);
        }
        s = uint16(t);
    }
    function _has(address[] memory ap, address who) private pure returns (bool) {
        for (uint256 i = 0; i < ap.length; i++) if (ap[i] == who) return true;
        return false;
    }

    /// Steps 2 and 3. Always evaluated on the state before the change.
    function _authority(uint256 id, address[] memory ap, bytes32 a, bytes memory data)
        internal view override returns (Decision memory d)
    {
        if (ap.length == 0) { d.why = "nobody approves"; return d; }
        if (a == A_ACT) {                                   // Derived: a delegate
            d.shape = Shape.Derived;
            bytes32 scope; (scope, , ) = abi.decode(data, (bytes32, uint256, address));
            (bool found, ) = _findDelegation(id, ap[0], scope);
            d.ok = ap.length == 1 && found;
            if (!d.ok) d.why = "the ticked party holds no delegation for this action";
            return d;
        }
        if (a == A_ACCEPT) {                                // Derived: only the other party
            d.shape = Shape.Derived;
            uint256 idx = abi.decode(data, (uint256));
            if (idx >= agreements[id].length) { d.why = "no such agreement"; return d; }
            d.ok = ap.length == 1 && ap[0] == agreements[id][idx].party;
            if (!d.ok) d.why = "only the other party can accept this agreement";
            return d;
        }
        (uint16 th, ) = core.threshold(id);
        uint16 held = _sum(id, ap);
        d.shape = Shape.Independent;
        d.required = th;
        d.held = held;
        if (a == A_REVOKE) {                                // per the record's own rule
            uint256 idx2 = abi.decode(data, (uint256));
            if (idx2 >= agreements[id].length) { d.why = "no such agreement"; return d; }
            Agreement storage g = agreements[id][idx2];
            bool owners = held > th;
            bool party = _has(ap, g.party);
            if (g.endBy == EndBy.Owner) d.ok = owners;
            else if (g.endBy == EndBy.Party) { d.ok = party; d.shape = Shape.Derived; }
            else { d.ok = owners || party; }
            if (!d.ok) d.why = g.endBy == EndBy.Party ? "only the other party can end this one early"
                : g.endBy == EndBy.Owner ? "only the owners above the threshold can end this one"
                : "needs the owners above the threshold, or the other party";
            return d;
        }
        d.ok = held > th;
    }

    /// Step 4. A delegate's authority is only as good as its delegators' authority NOW, under its policy.
    function _delegation(uint256 id, address[] memory ap, bytes32 a, bytes memory data) internal view override returns (string memory) {
        if (a != A_ACT) return "";
        (bytes32 scope, uint256 value, address cp) = abi.decode(data, (bytes32, uint256, address));
        (bool found, uint256 i) = _findDelegation(id, ap[0], scope);
        if (!found) return "no delegation covers this action";
        Agreement storage g = agreements[id][i];
        if (!g.accepted) return "the delegation is pending acceptance, so it is not in force";
        if (!(g.until == 0 || block.timestamp < g.until)) return "the delegation has expired";
        if (g.policy == Policy.Lapse && g.delegators.length != 0) {
            (uint16 th, ) = core.threshold(id);
            if (_sum(id, g.delegators) <= th) return "delegation lapsed: its delegators no longer hold authority";
        }
        if (g.valueCap != 0 && value > g.valueCap) return "the value is above the delegation's cap";
        if (g.counterparty != address(0) && cp != g.counterparty) return "not the counterparty this delegation allows";
        return "";
    }

    /// Step 5a. External inputs and stage rules (read from the token, which reads Verification and Recovery live).
    function _lifecycle(uint256 id, address[] memory ap, bytes32 a) internal view override {
        (uint8 life, uint8 flags) = core.lifeInfo(id);
        if (life == 2) revert WrongStage(2);
        if (flags & Flags.SUSPEND != 0) revert IsSuspended();
        if (life == 0) revert WrongStage(0);                      // nothing here exists before Active
        if (a != A_ACCEPT && a != A_ACT && !core.ownersVerified(id, ap)) revert NotAllowed("approver must be verified");
    }

    /// Step 5b.
    function _preconditions(uint256 id, address[] memory, bytes32 a, bytes memory data) internal view override {
        if (a == A_RENT || a == A_CUSTODY || a == A_DELEGATE) {
            _checkNew(id, a, abi.decode(data, (NewAgreement)));
        } else if (a == A_EXTEND) {
            (uint256 idx, uint64 extra) = abi.decode(data, (uint256, uint64));
            if (idx >= agreements[id].length) revert NotAllowed("no such agreement");
            Agreement storage g = agreements[id][idx];
            if (!_live(g)) revert NotAllowed("there is no active agreement to extend");
            if (g.until == 0) revert NotAllowed("this agreement has no end date, so there is nothing to extend");
            if (extra == 0) revert NotAllowed("extend by at least 1 second");
        } else if (a == A_ACCEPT) {
            uint256 idx = abi.decode(data, (uint256));
            Agreement storage g = agreements[id][idx];
            if (g.ended || g.accepted || !(g.until == 0 || block.timestamp < g.until)) revert NotAllowed("there is no pending agreement to accept");
            string memory why = _conflict(id, g.kind, g.nonExclusive);
            if (bytes(why).length != 0) revert NotAllowed(why);
        } else if (a == A_REVOKE) {
            uint256 idx = abi.decode(data, (uint256));
            Agreement storage g = agreements[id][idx];
            if (g.ended || !(g.until == 0 || block.timestamp < g.until)) revert NotAllowed("there is no active or pending agreement to end");
        }
    }

    function _checkNew(uint256 id, bytes32 a, NewAgreement memory n) private view {
        if (agreements[id].length >= MAX_AGREEMENTS) revert NotAllowed("too many agreements on this token");
        if (n.party == address(0)) revert NotAllowed("invalid party");
        if (n.until != 0 && n.until <= block.timestamp) revert NotAllowed("the end time is in the past");
        if (a == A_RENT && n.feeRef == bytes32(0)) revert NotAllowed("a rental needs a fee reference");
        if (a == A_DELEGATE && Scopes.isRightsScope(n.scope)) revert NotAllowed("that is a rights-holder action; the owner does not hold it");
        if (a != A_RENT && n.nonExclusive) revert NotAllowed("only a rental can be non-exclusive");
        if (a != A_DELEGATE) {
            string memory why = _conflict(id, a == A_RENT ? Kind.Rental : Kind.Custody, n.nonExclusive);
            if (bytes(why).length != 0) revert NotAllowed(why);
        }
        if (a != A_CUSTODY && n.licence != 0) {
            if (!IRightsLicence(core.rights()).isLiveLicence(id, n.licence - 1)) {
                revert NotAllowed("a copyright or licensing reason needs a live linked licence");
            }
        }
    }

    /// Would a live agreement of this kind clash with one already in force? "" if not.
    function _conflict(uint256 id, Kind k, bool nonExcl) private view returns (string memory) {
        Agreement[] storage ag = agreements[id];
        for (uint256 i = 0; i < ag.length; i++) {
            if (!_live(ag[i])) continue;
            if (k == Kind.Custody && ag[i].kind == Kind.Custody) return "the token is already held by a custodian";
            if (k == Kind.Rental && ag[i].kind == Kind.Rental) {
                if (!ag[i].nonExclusive) return "use is already held by an exclusive rental";
                if (!nonExcl) return "an exclusive rental cannot run alongside other rentals";
            }
        }
        return "";
    }

    /// Step 5c. Writes the proposed state and reports what it wrote. The invariants then test it.
    function _apply(uint256 id, address[] memory ap, bytes32 a, bytes memory data) internal override returns (uint8) {
        if (a == A_ACT) return 0;                     // a delegate acting changes no governed state: it is only recorded in History
        if (a == A_RENT || a == A_CUSTODY || a == A_DELEGATE) _add(id, a, ap, abi.decode(data, (NewAgreement)));
        else if (a == A_EXTEND) {
            (uint256 idx, uint64 extra) = abi.decode(data, (uint256, uint64));
            agreements[id][idx].until += extra;
        } else if (a == A_ACCEPT) {
            agreements[id][abi.decode(data, (uint256))].accepted = true;
        } else if (a == A_REVOKE) {
            agreements[id][abi.decode(data, (uint256))].ended = true;
        }
        return DB;
    }

    function _add(uint256 id, bytes32 a, address[] memory ap, NewAgreement memory n) private {
        Agreement storage g = agreements[id].push();
        Kind k = a == A_RENT ? Kind.Rental : a == A_CUSTODY ? Kind.Custody : Kind.Delegation;
        g.kind = k;
        g.party = n.party;
        g.scope = n.scope;
        g.until = n.until;
        g.accepted = !n.needsAcceptance;
        g.endBy = n.endBy;
        g.benefit = n.benefit;
        g.follows = k == Kind.Delegation ? false : n.follows;      // a delegation never follows the token
        g.policy = n.policy;
        g.purpose = k == Kind.Custody ? n.purpose : Purpose.Safekeeping;
        g.valueCap = n.valueCap;
        g.counterparty = n.counterparty;
        g.docRef = n.docRef;
        g.feeRef = n.feeRef;
        g.licence = k == Kind.Custody ? 0 : n.licence;
        g.nonExclusive = k == Kind.Rental && n.nonExclusive;
        if (k == Kind.Delegation) for (uint256 i = 0; i < ap.length; i++) g.delegators.push(ap[i]);
    }

    /// Step 5d. The commit gate's tests, run on the proposed state.
    function _invariants(uint256 id) internal view override {
        Agreement[] storage ag = agreements[id];
        uint256 rentals;
        uint256 exclusiveRentals;
        uint256 custody;
        uint256 live;
        for (uint256 i = 0; i < ag.length; i++) {
            if (!_live(ag[i])) continue;
            live++;
            if (ag[i].kind == Kind.Rental) { rentals++; if (!ag[i].nonExclusive) exclusiveRentals++; }
            else if (ag[i].kind == Kind.Custody) custody++;
            else if (Scopes.isRightsScope(ag[i].scope)) revert InvariantBroken("no delegate holds more than its delegator");
        }
        if (exclusiveRentals > 0 && rentals > 1) revert InvariantBroken("an exclusive rental has the use alone, and never mixes with other rentals");
        if (custody > 1) revert InvariantBroken("at most one live custody, so possession is never double-held");
        (uint8 life, ) = core.lifeInfo(id);
        if (life != 1 && live > 0) revert InvariantBroken("nothing is live unless the token is Active");
    }

    function _actionName(bytes32 a) internal pure override returns (string memory) {
        if (a == A_RENT) return "grantRental";
        if (a == A_CUSTODY) return "grantCustody";
        if (a == A_DELEGATE) return "grantDelegation";
        if (a == A_EXTEND) return "extend";
        if (a == A_ACCEPT) return "accept";
        if (a == A_REVOKE) return "revoke";
        return "delegatedAction";
    }

    // ================================================================ helpers
    function _live(Agreement storage g) private view returns (bool) {
        return !g.ended && g.accepted && (g.until == 0 || block.timestamp < g.until);
    }
    function _firstLive(uint256 id, Kind k) private view returns (bool, uint256) {
        Agreement[] storage ag = agreements[id];
        for (uint256 i = 0; i < ag.length; i++) if (ag[i].kind == k && _live(ag[i])) return (true, i);
        return (false, 0);
    }
    function _findDelegation(uint256 id, address who, bytes32 scope) private view returns (bool, uint256) {
        Agreement[] storage ag = agreements[id];
        for (uint256 i = 0; i < ag.length; i++) {
            Agreement storage g = ag[i];
            if (g.kind == Kind.Delegation && !g.ended && g.party == who && g.scope == scope) return (true, i);
        }
        return (false, 0);
    }

    // ================================================================ computed reads (never stored)
    function version(uint256 id) external view returns (uint64) { return vB[id] + 1; }
    function hasOpen(uint256 id) external view returns (bool) {
        Agreement[] storage ag = agreements[id];
        for (uint256 i = 0; i < ag.length; i++) {
            if (!ag[i].ended && (ag[i].until == 0 || block.timestamp < ag[i].until)) return true;
        }
        return false;
    }
    function agreementCount(uint256 id) external view returns (uint256) { return agreements[id].length; }
    function getAgreement(uint256 id, uint256 idx) external view returns (Agreement memory, bool live) {
        Agreement storage g = agreements[id][idx];
        return (g, _live(g));
    }
    /// USE: a live renter if there is one (any of the non-exclusive renters), otherwise the owners. A custodian has possession, not use.
    function canUse(uint256 id, address who) external view returns (bool) {
        Agreement[] storage ag = agreements[id];
        bool anyRental;
        for (uint256 i = 0; i < ag.length; i++) {
            if (ag[i].kind == Kind.Rental && _live(ag[i])) {
                anyRental = true;
                if (ag[i].party == who) return true;
            }
        }
        return !anyRental && core.sharesOf(id, who) > 0;
    }
    /// POSSESSION: the live custodian, or the zero address if the owners hold it themselves.
    function custodianOf(uint256 id) external view returns (address) {
        (bool f, uint256 i) = _firstLive(id, Kind.Custody);
        return f ? agreements[id][i].party : address(0);
    }
    /// Where airdrops and rewards go now: the other party of a live agreement that says so, else the owners.
    function benefitRecipient(uint256 id) external view returns (address party, bool toOwners) {
        Agreement[] storage ag = agreements[id];
        for (uint256 i = 0; i < ag.length; i++) {
            if (ag[i].kind != Kind.Delegation && _live(ag[i]) && ag[i].benefit == Benefit.Party) return (ag[i].party, false);
        }
        return (address(0), true);
    }
    // Read-only renter view (ERC-4907 style). The rental simply stops being live when `until` passes: no transaction.
    // With several non-exclusive rentals this returns the first live renter; use canUse for a specific party.
    function userOf(uint256 id) external view returns (address) {
        (bool f, uint256 i) = _firstLive(id, Kind.Rental);
        return f ? agreements[id][i].party : address(0);
    }
    function userExpires(uint256 id) external view returns (uint256) {
        (bool f, uint256 i) = _firstLive(id, Kind.Rental);
        return f ? agreements[id][i].until : 0;
    }
}

interface IRightsLicence { function isLiveLicence(uint256 id, uint256 idx) external view returns (bool); }
