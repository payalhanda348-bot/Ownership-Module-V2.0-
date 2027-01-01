// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

interface IOwnerCore {
    function sharesOf(uint256 id, address who) external view returns (uint16);
    function getOwners(uint256 id) external view returns (address[] memory);
    function held(uint256 id) external view returns (bool);
    function ownerOf(uint256 id) external view returns (address);
    function lifeInfo(uint256 id) external view returns (uint8 life, uint8 flags);
    function moduleAction(uint256 id, bytes32 a, bytes calldata data, uint64[3] calldata v, address who) external;
}
interface ISettleOffers {
    function assetAllowed(address asset) external view returns (bool);
    function consumeBuySell(uint256 tokenId, bytes32 ref, address payTo, address asset, uint256 amount) external;
    function breachOf(uint256 id) external view returns (uint256 tokenId, address payer, address asset, uint256 price, bool inDefault);
    function cured(uint256 id) external view returns (bool);
}

/// @title ARCOS Ownership Module, extension contract (TEST DEPLOYMENT ONLY, not audited)
/// @notice Part of the Ownership Module, not a module of its own. It holds three things that did not fit in the
///         Ownership contract's 24,576-byte limit, and it cannot change ownership by itself:
///           1. the BUY-SELL OFFER between co-owners (a way out of a deadlock, at a price per 1%)
///           2. GUARDIAN RECOVERY of a lost owner key (2 of 3 guardians, a waiting period, the owner can cancel)
///           3. the token's live on-chain description
///         Every change to ownership still goes through the Ownership contract's Authority Root: this contract only
///         states its own rule and then calls `moduleAction`, which runs the six steps like any other change.
contract ARCOSOwnershipExt {
    bytes32 public constant A_OFFER   = keccak256("buySellOffer");
    bytes32 public constant A_BUYOUT  = keccak256("buyout");
    bytes32 public constant A_RECOVER = keccak256("recoverKey");

    IOwnerCore public immutable core;
    ISettleOffers public immutable settlement;
    uint64 public immutable answerWindow;     // how long the holdout has to answer (30 days in production)
    uint64 public immutable payWindow;        // how long the buyer has to pay after the answer (30 days in production)
    uint16 public immutable buyoutLine;       // the share an owner needs to make an offer, in basis points (6000 = 60%)
    uint64 public immutable minWait;          // guardian recovery wait: lowest allowed (7 days in production)
    uint64 public immutable maxWait;          // guardian recovery wait: highest allowed (90 days in production)

    error NotAllowed(string why);

    constructor(address core_, address settlement_, uint64 answerWindow_, uint64 payWindow_, uint16 buyoutLine_, uint64 minWait_, uint64 maxWait_) {
        if (buyoutLine_ < 5100 || buyoutLine_ > 9900) revert NotAllowed("buyout line must be 51 to 99%");
        if (answerWindow_ == 0 || payWindow_ == 0 || minWait_ == 0 || maxWait_ < minWait_) revert NotAllowed("bad windows");
        core = IOwnerCore(core_);
        settlement = ISettleOffers(settlement_);
        answerWindow = answerWindow_;
        payWindow = payWindow_;
        buyoutLine = buyoutLine_;
        minWait = minWait_;
        maxWait = maxWait_;
    }

    // ============================================================================================ 1. buy-sell offer
    enum OfferState { None, Offered, Awaiting, Lapsed, Completed, Withdrawn }

    struct Offer {
        address by;            // the owner who made the offer (holds at least the buyout line)
        address to;            // the holdout the offer is made to
        address asset;         // the payment token the price is paid in (a layer 2 token on the Settlement's list)
        uint256 pricePerPct;   // price for 1% of the token, in `asset`
        bytes32 ref;           // the price agreement reference. The Settlement record uses the same reference.
        address buyer;         // set when the holdout answers, or when silence counts as a sale
        address seller;
        uint64 answerEnd;
        uint64 payEnd;         // 0 until the holdout answers
        uint8 choice;          // 0 no answer, 1 holdout sells, 2 holdout buys the offerer out
        uint8 closed;          // 0 open, 1 completed, 2 withdrawn
        uint256 rec;           // 0 = an ordinary offer. Not 0 = a forced sale for this missed obligation (Settlement record)
    }
    mapping(uint256 => Offer) private offers;

    event OfferMade(uint256 indexed tokenId, address indexed by, address indexed to, address asset, uint256 pricePerPct, bytes32 ref, uint64 answerEnd);
    event OfferAnswered(uint256 indexed tokenId, address indexed holdout, bool buyOut, uint64 payEnd);
    event OfferWithdrawn(uint256 indexed tokenId, address indexed by);
    event OfferCompleted(uint256 indexed tokenId, address indexed seller, address indexed buyer, uint16 bps, uint256 amount);

    /// Make an offer to a holdout. `v` are the three versions read just before. Opening the offer is a change to A
    /// (it raises the A version) and it locks share moves, sales and transfers until the offer ends.
    function makeOffer(uint256 id, uint64[3] calldata v, address to, address asset, uint256 pricePerPct, bytes32 ref) external {
        if (isOpen(id)) revert NotAllowed("an offer is already open");
        if (core.getOwners(id).length < 2) revert NotAllowed("an offer is between co-owners");
        if (core.sharesOf(id, msg.sender) < buyoutLine) revert NotAllowed("below the buyout line");
        if (to == msg.sender || core.sharesOf(id, to) == 0) revert NotAllowed("the holdout must be another owner");
        if (pricePerPct == 0 || ref == bytes32(0)) revert NotAllowed("a price and a reference are required");
        if (!settlement.assetAllowed(asset)) revert NotAllowed("asset not allowed");
        core.moduleAction(id, A_OFFER, abi.encode(msg.sender, to, pricePerPct), v, msg.sender);
        uint64 end = uint64(block.timestamp) + answerWindow;
        offers[id] = Offer(msg.sender, to, asset, pricePerPct, ref, address(0), address(0), end, 0, 0, 0, 0);
        emit OfferMade(id, msg.sender, to, asset, pricePerPct, ref, end);
    }

    /// The holdout answers: sell to the offerer, or buy the offerer out at the same price. Silence for the whole
    /// answer window counts as selling.
    function answer(uint256 id, bool buyOut) external {
        Offer storage o = offers[id];
        if (_state(o) != OfferState.Offered) revert NotAllowed("no offer is waiting for an answer");
        if (msg.sender != o.to) revert NotAllowed("only the holdout answers");
        if (buyOut && o.rec != 0) revert NotAllowed("an owner in default cannot buy out");
        o.choice = buyOut ? 2 : 1;
        o.payEnd = uint64(block.timestamp) + payWindow;
        emit OfferAnswered(id, msg.sender, buyOut, o.payEnd);
    }

    /// The offerer may withdraw only before the holdout answers.
    function withdraw(uint256 id) external {
        Offer storage o = offers[id];
        if (_state(o) != OfferState.Offered) revert NotAllowed("the offer can no longer be withdrawn");
        if (msg.sender != o.by) revert NotAllowed("only the offerer withdraws");
        o.closed = 2;
        emit OfferWithdrawn(id, msg.sender);
    }

    /// Anyone may complete once the price is paid in Settlement. The paid record must match the offer exactly and is
    /// marked used. The seller's whole share moves to the buyer through the Authority Root. If a hold is in force,
    /// or anything else fails, everything reverts and the record stays unused.
    function complete(uint256 id, uint64[3] calldata v) external {
        Offer storage o = offers[id];
        if (_state(o) != OfferState.Awaiting) revert NotAllowed("nothing is waiting for payment");
        if (o.rec != 0 && settlement.cured(o.rec)) revert NotAllowed("the default was cured");
        (address buyer, address seller) = _parties(o);
        uint16 bps = core.sharesOf(id, seller);
        if (bps == 0 || core.sharesOf(id, buyer) == 0) revert NotAllowed("a party no longer holds a share");
        uint256 amount = o.pricePerPct * bps / 100;
        settlement.consumeBuySell(id, o.ref, seller, o.asset, amount);
        o.closed = 1;
        core.moduleAction(id, A_BUYOUT, abi.encode(seller, buyer, bps), v, buyer);
        emit OfferCompleted(id, seller, buyer, bps, amount);
    }

    // ---------------------------------------------------------------------------------------- forced sale on a breach
    /// An owner at or above the buyout line starts a FORCED SALE of a minority owner's whole share, because that owner
    /// accepted an obligation (in Settlement) and missed its date. Three limits: the obligation was accepted by the
    /// payer before the date; the price per 1% was written in the obligation in advance, not chosen now; and the
    /// payer may cure by paying the overdue amount at any time before completion. The payer cannot buy out in
    /// return and silence counts as a sale. Payment still goes through Settlement, to the payer, and completion
    /// moves the share through the Authority Root like any other buyout.
    function declareBreach(uint256 id, uint64[3] calldata v, uint256 recordId) external {
        if (isOpen(id)) revert NotAllowed("an offer is already open");
        if (core.sharesOf(id, msg.sender) < buyoutLine) revert NotAllowed("below the buyout line");
        (uint256 tid, address payer, address asset, uint256 price, bool inDefault) = settlement.breachOf(recordId);
        if (tid != id || !inDefault) revert NotAllowed("no accepted, overdue obligation for this token");
        if (payer == msg.sender || core.sharesOf(id, payer) == 0) revert NotAllowed("the payer must be another owner");
        if (!settlement.assetAllowed(asset)) revert NotAllowed("asset not allowed");
        core.moduleAction(id, A_OFFER, abi.encode(msg.sender, payer, price), v, msg.sender);
        uint64 end = uint64(block.timestamp) + answerWindow;
        bytes32 ref = keccak256(abi.encode("breach", recordId));
        offers[id] = Offer(msg.sender, payer, asset, price, ref, address(0), address(0), end, 0, 0, 0, recordId);
        emit OfferMade(id, msg.sender, payer, asset, price, ref, end);
    }

    /// Anyone may end a forced sale once the obligation has been paid. This also frees the token's locks.
    function closeIfCured(uint256 id) external {
        Offer storage o = offers[id];
        if (o.rec == 0 || !isOpen(id) || !settlement.cured(o.rec)) revert NotAllowed("nothing to close");
        o.closed = 2;
        emit OfferWithdrawn(id, o.by);
    }

    /// What the buyer must pay, in the offer's asset, for the seller's current share.
    function amountDue(uint256 id) external view returns (uint256) {
        Offer storage o = offers[id];
        (, address seller) = _parties(o);
        return o.pricePerPct * core.sharesOf(id, seller) / 100;
    }

    function state(uint256 id) external view returns (OfferState) { return _state(offers[id]); }

    /// True while an offer is waiting for an answer or for payment. Ownership reads this to lock share moves, sales
    /// and transfers. A lapsed, completed or withdrawn offer unlocks by itself, with no one needing to act.
    function isOpen(uint256 id) public view returns (bool) {
        OfferState s = _state(offers[id]);
        return s == OfferState.Offered || s == OfferState.Awaiting;
    }

    function getOffer(uint256 id) external view returns (Offer memory o, address buyer, address seller, uint64 payDeadline) {
        o = offers[id];
        (buyer, seller) = _parties(offers[id]);
        payDeadline = o.payEnd != 0 ? o.payEnd : (o.by == address(0) ? 0 : o.answerEnd + payWindow);
    }

    function _parties(Offer storage o) private view returns (address buyer, address seller) {
        if (o.choice == 2) return (o.to, o.by);
        return (o.by, o.to);                       // the holdout sold, or stayed silent: that counts as a sale
    }

    function _state(Offer storage o) private view returns (OfferState) {
        if (o.by == address(0)) return OfferState.None;
        if (o.closed == 1) return OfferState.Completed;
        if (o.closed == 2) return OfferState.Withdrawn;
        if (o.choice == 0) {
            if (block.timestamp < o.answerEnd) return OfferState.Offered;
            return block.timestamp > o.answerEnd + payWindow ? OfferState.Lapsed : OfferState.Awaiting;
        }
        return block.timestamp > o.payEnd ? OfferState.Lapsed : OfferState.Awaiting;
    }

    // ============================================================================================ 2. guardian recovery
    struct Guard { address[3] g; uint64 wait; }
    struct Request { address owner; address newKey; uint8 mask; bool waiting; uint64 until; }
    struct Change { address[3] g; uint64 wait; uint64 until; bool pending; }
    mapping(uint256 => Guard) private guards;
    mapping(uint256 => Request) private reqs;
    mapping(uint256 => Change) private changes;

    event GuardiansSet(uint256 indexed tokenId, address[3] guardians, uint64 wait);
    event GuardianChangeRequested(uint256 indexed tokenId, address[3] guardians, uint64 wait, uint64 appliesAt);
    event GuardianChangeCancelled(uint256 indexed tokenId, address indexed by);
    event RecoveryApproved(uint256 indexed tokenId, address indexed guardian, address owner, address newKey);
    event RecoveryStarted(uint256 indexed tokenId, address owner, address newKey, uint64 until);
    event RecoveryCancelled(uint256 indexed tokenId, address indexed owner);
    event RecoveryCommitted(uint256 indexed tokenId, address owner, address newKey);

    /// Name the three guardians and the waiting period. Once, by the token holder. None of the guardians may be an owner.
    function setGuardians(uint256 id, address[3] calldata g, uint64 wait) external {
        if (guards[id].g[0] != address(0)) revert NotAllowed("guardians are already set; change them with a delay");
        if (msg.sender != core.ownerOf(id)) revert NotAllowed("the token holder sets the guardians");
        _checkGuardians(id, g, wait);
        guards[id] = Guard(g, wait);
        emit GuardiansSet(id, g, wait);
    }

    /// Replacing guardians waits the same period before it applies, so a thief holding one key cannot swap them at once.
    function requestGuardianChange(uint256 id, address[3] calldata g, uint64 wait) external {
        if (guards[id].g[0] == address(0)) revert NotAllowed("no guardians are set");
        if (core.sharesOf(id, msg.sender) == 0) revert NotAllowed("an owner requests a change");
        if (changes[id].pending) revert NotAllowed("a change is already waiting");
        _checkGuardians(id, g, wait);
        uint64 when = uint64(block.timestamp) + guards[id].wait;
        changes[id] = Change(g, wait, when, true);
        emit GuardianChangeRequested(id, g, wait, when);
    }

    function cancelGuardianChange(uint256 id) external {
        if (core.sharesOf(id, msg.sender) == 0) revert NotAllowed("an owner cancels");
        if (!changes[id].pending) revert NotAllowed("nothing is waiting");
        delete changes[id];
        emit GuardianChangeCancelled(id, msg.sender);
    }

    /// Anyone applies a change once its delay has passed.
    function applyGuardianChange(uint256 id) external {
        Change storage c = changes[id];
        if (!c.pending || block.timestamp < c.until) revert NotAllowed("the delay has not passed");
        _checkGuardians(id, c.g, c.wait);
        guards[id] = Guard(c.g, c.wait);
        emit GuardiansSet(id, c.g, c.wait);
        delete changes[id];
    }

    /// A guardian approves moving `owner`'s claim to `newKey`. The second distinct guardian's approval starts the wait.
    function approveRecovery(uint256 id, address owner, address newKey) external {
        Guard storage gd = guards[id];
        uint8 bit;
        for (uint8 i = 0; i < 3; i++) if (gd.g[i] == msg.sender) bit = uint8(1) << i;
        if (bit == 0) revert NotAllowed("not a guardian of this token");
        (uint8 life, ) = core.lifeInfo(id);
        if (life == 2) revert NotAllowed("the token has ended");
        if (core.held(id)) revert NotAllowed("a hold is in force");
        if (core.sharesOf(id, owner) == 0 || newKey == address(0) || newKey == owner) revert NotAllowed("bad owner or new key");
        Request storage r = reqs[id];
        if (r.waiting) revert NotAllowed("a recovery is already waiting");
        if (r.owner != owner || r.newKey != newKey) { r.owner = owner; r.newKey = newKey; r.mask = 0; }
        r.mask |= bit;
        emit RecoveryApproved(id, msg.sender, owner, newKey);
        if (_count(r.mask) >= 2) {
            r.waiting = true;
            r.until = uint64(block.timestamp) + gd.wait;
            emit RecoveryStarted(id, owner, newKey, r.until);
        }
    }

    /// The owner cancels while their key still works. If the key is truly lost, nobody can cancel.
    function cancelRecovery(uint256 id) external {
        Request storage r = reqs[id];
        if (!r.waiting) revert NotAllowed("no recovery is waiting");
        if (msg.sender != r.owner) revert NotAllowed("only the owner cancels");
        delete reqs[id];
        emit RecoveryCancelled(id, msg.sender);
    }

    /// Anyone commits after the wait, if no hold is in force. The owner's whole share moves to the new key through the
    /// Authority Root. Agreements that do not follow the token, and every delegation, end.
    function commitRecovery(uint256 id, uint64[3] calldata v) external {
        Request storage r = reqs[id];
        if (!r.waiting) revert NotAllowed("no recovery is waiting");
        if (block.timestamp < r.until) revert NotAllowed("the waiting period has not ended");
        if (core.held(id)) revert NotAllowed("a hold is in force");
        address owner = r.owner;
        address newKey = r.newKey;
        uint16 bps = core.sharesOf(id, owner);
        delete reqs[id];
        core.moduleAction(id, A_RECOVER, abi.encode(owner, newKey, bps), v, owner);
        emit RecoveryCommitted(id, owner, newKey);
    }

    function guardiansOf(uint256 id) external view returns (address[3] memory g, uint64 wait) { return (guards[id].g, guards[id].wait); }
    function recoveryOf(uint256 id) external view returns (address owner, address newKey, uint8 approvals, bool waiting, uint64 until) {
        Request storage r = reqs[id];
        return (r.owner, r.newKey, _count(r.mask), r.waiting, r.until);
    }
    function pendingChange(uint256 id) external view returns (address[3] memory g, uint64 wait, uint64 appliesAt, bool pending) {
        Change storage c = changes[id];
        return (c.g, c.wait, c.until, c.pending);
    }

    function _count(uint8 m) private pure returns (uint8 n) {
        for (uint8 i = 0; i < 3; i++) if (m & (uint8(1) << i) != 0) n++;
    }

    function _checkGuardians(uint256 id, address[3] memory g, uint64 wait) private view {
        if (wait < minWait || wait > maxWait) revert NotAllowed("waiting period out of range");
        for (uint256 i = 0; i < 3; i++) {
            if (g[i] == address(0) || core.sharesOf(id, g[i]) != 0) revert NotAllowed("a guardian must be a non-owner");
            for (uint256 j = 0; j < i; j++) if (g[i] == g[j]) revert NotAllowed("guardians must differ");
        }
    }

    // ============================================================================================ 3. token type and description
    mapping(uint256 => uint8) public kindOf;       // 0 not set, 1 Art, 2 Membership, 3 AI Agent
    event KindSet(uint256 indexed tokenId, uint8 kind);

    /// The token holder labels what the token is, once. It changes no rule: the same rules apply to every type.
    function setKind(uint256 id, uint8 kind) external {
        if (kindOf[id] != 0 || kind == 0 || kind > 3) revert NotAllowed("type already set, or not 1 to 3");
        if (msg.sender != core.ownerOf(id)) revert NotAllowed("the token holder sets the type");
        kindOf[id] = kind;
        emit KindSet(id, kind);
    }

    function kindName(uint256 id) public view returns (string memory) {
        uint8 k = kindOf[id];
        return k == 1 ? "Art" : k == 2 ? "Membership" : k == 3 ? "AI Agent" : "Unset";
    }

    /// The token's stage in words, computed from the life stage and the live flags (nothing is stored).
    function stage(uint256 id) public view returns (string memory) {
        (uint8 life, uint8 f) = core.lifeInfo(id);
        if (life == 2) return "Ended";
        if (f & 0x16 != 0) {                                  // suspended: not verified, or a hold
            if (life == 0 && f & 0x10 == 0) return "Minted, waiting for verification";
            return "Suspended";
        }
        return life == 0 ? "Minted" : "Active";
    }

    function uri(uint256 id) external view returns (string memory) {
        string memory json = string.concat(
            '{"name":"ARCOS #', Strings.toString(id),
            '","description":"ARCOS test token, no value.",',
            '"attributes":[{"trait_type":"Stage","value":"', stage(id),
            '"},{"trait_type":"Type","value":"', kindName(id),
            '"},{"trait_type":"Owners","value":', Strings.toString(core.getOwners(id).length),
            '}]}'
        );
        return string.concat("data:application/json;base64,", Base64.encode(bytes(json)));
    }
}
