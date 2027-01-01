// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AuthorityRoot} from "./AuthorityRoot.sol";
import {ICore, Scopes, Flags} from "./Common.sol";

/// @title ARCOS Ownership Module V1.7: Domain C, Rights over the Work (TEST DEPLOYMENT ONLY, not audited)
/// @notice Copyright, trademark, patent and design: who holds each right, licences, assignments, and delegation
///         for a rights holder. Runs the same Authority Root path. It can read ownership but never write it.
///
/// TWO MODES, fixed when the token is minted:
///   Separate  The token carries no rights. The holder of each right approves alone; owner shares do not count here.
///   Attached  Each right can be assigned to the token's owners. ONE RIGHT AT A TIME: every right has its own signed
///             assignment (a link or hash), and trademark, patent and design also need a registry change record.
///             Until both are recorded the assignment is PENDING and authority stays with the current holder. Once
///             effective, the owners above the threshold act as the holder, the right moves with the token, and it
///             can no longer be assigned to a third party. The module records the agreed terms. The registry, not this
///             contract, decides who holds a registered right in law.
contract ARCOSRights is AuthorityRoot {
    enum Right { Copyright, Trademark, Patent, Design }
    enum WKind { Licence, Assignment, RightsDelegation, AttachAssignment }

    struct Work {
        WKind kind;
        Right right;
        address party;
        bytes32 scope;
        bytes32 territory;
        bool exclusive;
        bool followsToken;        // licence goes to whoever owns the token
        uint64 until;
        bool ended;
        bytes32 reg;              // registration pointer (trademark, patent, design)
        address by;
    }

    /// The per-right assignment to the token's owners (Attached mode).
    struct Attach {
        bytes32 ref;              // the signed assignment: link or hash
        bytes32 registryChange;   // the registry's change record (trademark, patent, design)
        bool effective;
    }

    uint256 public constant MAX_WORKS = 32;           // pilot cap per token: keeps every loop bounded

    bytes32 public constant A_LICENCE = keccak256("grantLicence");
    bytes32 public constant A_ASSIGN  = keccak256("assignRight");
    bytes32 public constant A_ATTACH  = keccak256("attachRight");
    bytes32 public constant A_RDELEG  = keccak256("delegateRight");
    bytes32 public constant A_REVWORK = keccak256("revokeWork");

    ICore public immutable core;
    mapping(uint256 => address[4]) private holders;   // copyright, trademark, patent, design (0 = unclaimed)
    mapping(uint256 => bool) public attachedMode;
    mapping(uint256 => mapping(uint8 => Attach)) private asg;
    mapping(uint256 => Work[]) private works;
    mapping(uint256 => uint64) private vC;            // stored as an offset: the version reads vC + 1

    error WrongStage(uint8 stage);
    error IsSuspended();

    constructor(address core_) { core = ICore(core_); }

    function _one(address a) private pure returns (address[] memory r) { r = new address[](1); r[0] = a; }

    /// Called by the token contract at mint: who holds each right from the start, and the mode.
    function init(uint256 id, address[4] calldata h, bool attached) external {
        if (msg.sender != address(core)) revert NotAllowed("only the token");
        holders[id] = h;
        attachedMode[id] = attached;
    }

    // ================================================================ public actions: all call the one root
    function grantLicence(
        uint256 id, uint64[3] calldata v, Right r, address party, bytes32 scope, bytes32 territory,
        bool exclusive, bool followsToken, uint64 until, bytes32 reg
    ) external {
        _execute(id, A_LICENCE, abi.encode(r, party, scope, territory, exclusive, followsToken, until, reg), v, _one(msg.sender));
    }
    function assignRight(uint256 id, uint64[3] calldata v, Right r, address to, bytes32 reg) external {
        _execute(id, A_ASSIGN, abi.encode(r, to, reg), v, _one(msg.sender));
    }
    /// Attached mode: assign one right to the token's owners. Call once with the signed assignment; for a registered right,
    /// call again (assignmentRef may then be 0) with the registry's change record to make it effective.
    function attachRight(uint256 id, uint64[3] calldata v, Right r, bytes32 assignmentRef, bytes32 registryChange) external {
        _execute(id, A_ATTACH, abi.encode(r, assignmentRef, registryChange), v, _one(msg.sender));
    }
    function delegateRight(uint256 id, uint64[3] calldata v, Right r, address party, bytes32 scope, uint64 until) external {
        _execute(id, A_RDELEG, abi.encode(r, party, scope, until), v, _one(msg.sender));
    }
    function revokeWork(uint256 id, uint64[3] calldata v, uint256 idx) external {
        _execute(id, A_REVWORK, abi.encode(idx), v, _one(msg.sender));
    }

    /// Joint approval, for an attached right whose authority sits with the token's owners (signatures checked by the token contract).
    function executeJoint(
        uint256 id, bytes32 action, bytes calldata data, uint64[3] calldata v, uint256 deadline,
        address[] calldata signers, bytes[] calldata sigs
    ) external {
        if (!core.verifyJoint(address(this), id, action, data, v, deadline, signers, sigs)) revert NotAllowed("the approvals are not valid");
        _execute(id, action, data, v, signers);
    }

    /// Called by the token when its holder changes. An attached, effective right changes hands with the token (C is written).
    function onHolderChanged(uint256 id) external view returns (bool moved) {
        if (msg.sender != address(core)) revert NotAllowed("only the token");
        return _anyEff(id);
    }

    /// Raise C's version once, as part of a commit that wrote C from the token's side.
    function bump(uint256 id) external {
        if (msg.sender != address(core)) revert NotAllowed("only the token");
        vC[id] += 1;
    }

    // ================================================================ the hooks (Domain C rules)
    function _version(uint256 id, uint8 d) internal view override returns (uint64) {
        if (d == 0) return core.versionA(id);        // to know the token exists, and when authority sits with the owners
        if (d == 2) return vC[id] + 1;
        return 0;
    }
    function _versions(uint256 id) internal view override returns (uint64[3] memory v) {
        v[0] = core.versionA(id);
        v[2] = vC[id] + 1;
    }
    function _bump(uint256 id, uint8) internal override { vC[id] += 1; }

    function _rightOf(uint256 id, bytes32 a, bytes memory data) private view returns (bool known, Right r) {
        if (a == A_REVWORK) {
            uint256 wi = abi.decode(data, (uint256));
            if (wi >= works[id].length) return (false, Right.Copyright);
            return (true, works[id][wi].right);
        }
        return (true, abi.decode(data, (Right)));
    }

    /// Reads C. When the right is attached and effective, authority sits with the token's owners, so it also reads A.
    function _reads(uint256 id, bytes32 a, bytes memory data) internal view override returns (uint8) {
        if (a == A_ATTACH) return DC;
        (bool known, Right r) = _rightOf(id, a, data);
        return (known && _eff(id, r)) ? DA | DC : DC;
    }

    function _eff(uint256 id, Right r) private view returns (bool) {
        return attachedMode[id] && asg[id][uint8(r)].effective;
    }
    function _anyEff(uint256 id) private view returns (bool) {
        if (!attachedMode[id]) return false;
        for (uint8 i = 0; i < 4; i++) if (asg[id][i].effective) return true;
        return false;
    }

    function _has(address[] memory ap, address who) private pure returns (bool) {
        for (uint256 i = 0; i < ap.length; i++) if (ap[i] == who) return true;
        return false;
    }
    function _sum(uint256 id, address[] memory ap) private view returns (uint16 s) {
        uint256 t;
        for (uint256 i = 0; i < ap.length; i++) {
            for (uint256 j = 0; j < i; j++) if (ap[i] == ap[j]) revert NotAllowed("the same approver is listed twice");
            t += core.sharesOf(id, ap[i]);
        }
        s = uint16(t);
    }

    /// Steps 2 and 3: Independent. Separate mode (or a right not yet attached): the holder of that right.
    /// An attached, effective right: the owners holding more than the threshold.
    function _authority(uint256 id, address[] memory ap, bytes32 a, bytes memory data)
        internal view override returns (Decision memory d)
    {
        if (ap.length == 0) { d.why = "nobody approves"; return d; }
        (bool known, Right r) = _rightOf(id, a, data);
        if (!known) { d.why = "no such record"; return d; }
        d.shape = Shape.Independent;
        if (a != A_ATTACH && _eff(id, r)) {
            (uint16 th, ) = core.threshold(id);
            d.required = th;
            d.held = _sum(id, ap);
            d.ok = d.held > th;
            if (!d.ok) d.why = "this right is attached to the token: the owners above the threshold act as its holder";
            return d;
        }
        address h = holders[id][uint8(r)];
        d.ok = h != address(0) && _has(ap, h);
        if (!d.ok) d.why = "this needs the holder of that right; owner shares do not count here";
    }

    function _delegation(uint256, address[] memory, bytes32, bytes memory) internal pure override returns (string memory) { return ""; }

    /// Step 5a. External inputs and stage rules (read from the token, which reads Verification and Recovery live).
    function _lifecycle(uint256 id, address[] memory ap, bytes32) internal view override {
        (uint8 life, uint8 flags) = core.lifeInfo(id);
        if (life == 2) revert WrongStage(2);
        if (flags & Flags.SUSPEND != 0) revert IsSuspended();
        if (flags & Flags.RIGHTS != 0) revert NotAllowed("the rights holder claim is not verified");
        if (life == 0) revert WrongStage(0);
        if (!core.ownersVerified(id, ap)) revert NotAllowed("approver must be verified");
    }

    /// Step 5b.
    function _preconditions(uint256 id, address[] memory, bytes32 a, bytes memory data) internal view override {
        if (a == A_LICENCE) {
            if (works[id].length >= MAX_WORKS) revert NotAllowed("too many records on this token");
            _checkLicence(id, data);
        } else if (a == A_ASSIGN) {
            if (works[id].length >= MAX_WORKS) revert NotAllowed("too many records on this token");
            (Right r, address to, bytes32 reg) = abi.decode(data, (Right, address, bytes32));
            if (_eff(id, r)) revert NotAllowed("this right is attached to the token and moves with it; it cannot be assigned to anyone else");
            if (r != Right.Copyright && reg == bytes32(0)) revert NotAllowed("a registered right needs its registry reference");
            if (to == address(0) || to == holders[id][uint8(r)]) revert NotAllowed("invalid recipient");
        } else if (a == A_ATTACH) {
            if (works[id].length >= MAX_WORKS) revert NotAllowed("too many records on this token");
            (Right r, bytes32 ref, ) = abi.decode(data, (Right, bytes32, bytes32));
            if (!attachedMode[id]) revert NotAllowed("this token is in Separate mode: no right can be attached");
            Attach storage att = asg[id][uint8(r)];
            if (att.effective) revert NotAllowed("this right is already attached");
            if (ref == bytes32(0) && att.ref == bytes32(0)) {
                revert NotAllowed("attaching a right needs its own signed assignment to the token owners; one assignment covers one right only");
            }
        } else if (a == A_RDELEG) {
            if (works[id].length >= MAX_WORKS) revert NotAllowed("too many records on this token");
            (, address party, bytes32 scope, ) = abi.decode(data, (Right, address, bytes32, uint64));
            if (party == address(0)) revert NotAllowed("invalid recipient");
            if (Scopes.isOwnerScope(scope)) revert NotAllowed("that is an owner action; the rights holder does not hold it");
        } else if (a == A_REVWORK) {
            Work storage w = works[id][abi.decode(data, (uint256))];
            if (!_wlive(w)) revert NotAllowed("there is no active record to end");
        }
    }

    function _checkLicence(uint256 id, bytes memory data) private view {
        (Right r, , bytes32 scope, bytes32 terr, bool excl, , , bytes32 reg) =
            abi.decode(data, (Right, address, bytes32, bytes32, bool, bool, uint64, bytes32));
        if (r != Right.Copyright && reg == bytes32(0)) revert NotAllowed("a registered right needs its registry reference");
        Work[] storage ws = works[id];
        for (uint256 i = 0; i < ws.length; i++) {
            Work storage w = ws[i];
            if (w.kind == WKind.Licence && _wlive(w) && w.right == r && w.scope == scope && (w.exclusive || excl) &&
                (w.territory == terr || w.territory == Scopes.WORLDWIDE || terr == Scopes.WORLDWIDE)) {
                revert NotAllowed("conflicts with an active exclusive licence for the same use and territory");
            }
        }
    }

    /// Step 5c. Writes the proposed state and reports what it wrote. The invariants then test it.
    function _apply(uint256 id, address[] memory ap, bytes32 a, bytes memory data) internal override returns (uint8) {
        if (a == A_LICENCE) {
            (Right r, address party, bytes32 scope, bytes32 terr, bool excl, bool fol, uint64 until, bytes32 reg) =
                abi.decode(data, (Right, address, bytes32, bytes32, bool, bool, uint64, bytes32));
            Work storage w = works[id].push();
            w.kind = WKind.Licence; w.right = r; w.party = fol ? address(0) : party; w.scope = scope; w.territory = terr;
            w.exclusive = excl; w.followsToken = fol; w.until = until; w.reg = reg; w.by = _byOf(id, r, ap);
        } else if (a == A_ASSIGN) {
            (Right r, address to, bytes32 reg) = abi.decode(data, (Right, address, bytes32));
            Work storage w = works[id].push();
            w.kind = WKind.Assignment; w.right = r; w.party = to; w.reg = reg; w.by = holders[id][uint8(r)];
            holders[id][uint8(r)] = to;
            _endDelegations(id, r);                                 // delegations for that right end with the assignment
        } else if (a == A_ATTACH) {
            _doAttach(id, data);
        } else if (a == A_RDELEG) {
            (Right r, address party, bytes32 scope, uint64 until) = abi.decode(data, (Right, address, bytes32, uint64));
            Work storage w = works[id].push();
            w.kind = WKind.RightsDelegation; w.right = r; w.party = party; w.scope = scope; w.until = until; w.by = _byOf(id, r, ap);
        } else if (a == A_REVWORK) {
            works[id][abi.decode(data, (uint256))].ended = true;
        }
        return DC;
    }

    function _byOf(uint256 id, Right r, address[] memory ap) private view returns (address) {
        return _eff(id, r) ? core.ownerOf(id) : ap[0] == holders[id][uint8(r)] ? ap[0] : holders[id][uint8(r)];
    }

    function _endDelegations(uint256 id, Right r) private {
        Work[] storage ws = works[id];
        for (uint256 i = 0; i < ws.length; i++) {
            if (ws[i].kind == WKind.RightsDelegation && ws[i].right == r) ws[i].ended = true;
        }
    }

    function _doAttach(uint256 id, bytes memory data) private {
        (Right r, bytes32 ref, bytes32 rchg) = abi.decode(data, (Right, bytes32, bytes32));
        Attach storage att = asg[id][uint8(r)];
        if (ref != bytes32(0)) att.ref = ref;
        if (rchg != bytes32(0)) att.registryChange = rchg;
        att.effective = att.ref != bytes32(0) && (r == Right.Copyright || att.registryChange != bytes32(0));
        Work storage w = works[id].push();
        w.kind = WKind.AttachAssignment; w.right = r; w.party = core.ownerOf(id); w.reg = att.registryChange; w.scope = att.ref;
        w.by = holders[id][uint8(r)];
        if (att.effective) _endDelegations(id, r);                   // the former holder's delegations end when authority passes
    }

    /// Step 5d. The commit gate's tests, run on the proposed state.
    function _invariants(uint256 id) internal view override {
        Work[] storage ws = works[id];
        uint256 live;
        for (uint256 i = 0; i < ws.length; i++) {
            if (!_wlive(ws[i])) continue;
            live++;
            if (ws[i].kind == WKind.RightsDelegation && Scopes.isOwnerScope(ws[i].scope)) revert InvariantBroken("no delegate holds more than its delegator");
            if (ws[i].kind == WKind.Licence && ws[i].exclusive) {
                for (uint256 j = 0; j < ws.length; j++) {
                    if (j != i && _wlive(ws[j]) && ws[j].kind == WKind.Licence && ws[j].right == ws[i].right && ws[j].scope == ws[i].scope &&
                        (ws[i].territory == ws[j].territory || ws[i].territory == Scopes.WORLDWIDE || ws[j].territory == Scopes.WORLDWIDE)) {
                        revert InvariantBroken("no two live exclusive licences overlap");
                    }
                }
            }
        }
        (uint8 life, ) = core.lifeInfo(id);
        if (life != 1 && live > 0) revert InvariantBroken("nothing is live unless the token is Active");
    }

    function _actionName(bytes32 a) internal pure override returns (string memory) {
        if (a == A_LICENCE) return "grantLicence";
        if (a == A_ASSIGN) return "assignRight";
        if (a == A_ATTACH) return "attachRight";
        if (a == A_RDELEG) return "delegateRight";
        return "revokeWork";
    }

    // ================================================================ helpers and computed reads
    function _wlive(Work storage w) private view returns (bool) {
        return !w.ended && w.kind != WKind.Assignment && w.kind != WKind.AttachAssignment && (w.until == 0 || block.timestamp < w.until);
    }
    function version(uint256 id) external view returns (uint64) { return vC[id] + 1; }
    function anyEffective(uint256 id) external view returns (bool) { return _anyEff(id); }
    function isEffective(uint256 id, Right r) external view returns (bool) { return _eff(id, r); }
    function attachmentOf(uint256 id, Right r) external view returns (Attach memory) { return asg[id][uint8(r)]; }
    /// Who holds the right now: the holder, or, for an attached right, the token holder acting for the owners above the threshold.
    function holderOf(uint256 id, Right r) external view returns (address) {
        return _eff(id, r) ? core.ownerOf(id) : holders[id][uint8(r)];
    }
    function hasOpen(uint256 id) external view returns (bool) {
        Work[] storage ws = works[id];
        for (uint256 i = 0; i < ws.length; i++) if (_wlive(ws[i])) return true;
        return false;
    }
    function isLiveLicence(uint256 id, uint256 idx) external view returns (bool) {
        if (idx >= works[id].length) return false;
        Work storage w = works[id][idx];
        return w.kind == WKind.Licence && _wlive(w);
    }
    function workCount(uint256 id) external view returns (uint256) { return works[id].length; }
    function getWork(uint256 id, uint256 idx) external view returns (Work memory, bool live) {
        Work storage w = works[id][idx];
        return (w, _wlive(w));
    }
    /// A licence that follows the token belongs to whoever holds the token now.
    function licenseeOf(uint256 id, uint256 idx) external view returns (address) {
        Work storage w = works[id][idx];
        return w.followsToken ? core.ownerOf(id) : w.party;
    }
}
