// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// Reads from the Ownership Module. Nothing here can write ownership.
interface IOwnershipRead {
    function getOwners(uint256 id) external view returns (address[] memory);
    function sharesOf(uint256 id, address who) external view returns (uint16);
    function held(uint256 id) external view returns (bool);
}

/// ARCOS Settlement: the on-chain payment portal that sits BESIDE the Ownership Module (a fifth contract).
///
/// What it is: money in, split by ownership share, owners pull their part. It records every payment against a price
/// record. It answers ONE question for the Ownership Module's payment gate: "has payment for this record settled?"
/// What it is not: it cannot move a token, a share, an agreement or a right. Ownership never holds money and this
/// contract never holds authority. It reads the owners and shares from Ownership at the moment of payment.
///
/// Two ways in:
///   1. A price RECORD (amount, asset, payer, purpose, reference). Paid once, in full. A sale, an assignment, a buy-sell
///      price or one instalment waits for `settled(recordId)`.
///   2. An INCOME deposit (rental fee, licence fee, royalty). Any payer, any amount, no record needed.
/// Either way the amount is credited to the token's owners by their share AT THAT MOMENT. A later change of shares never
/// changes what an earlier payment credited. Owners withdraw their own credit; nobody can pay out around them.
///
/// Fail closed: an asset that is not on the admin's list, a fee-on-transfer token, a held token, a stale deadline or a
/// wrong amount all revert, and nothing is credited.
contract ARCOSSettlement {
    using SafeERC20 for IERC20;

    enum Purpose { Sale, Rental, Licence, Assignment, BuySell, Other, Obligation }
    enum Status { None, Open, Paid, Cancelled, Used }

    struct Record {
        uint256 tokenId;
        address payer;      // address(0) = anyone may pay
        address payTo;      // address(0) = split to the owners by share. A BuySell price goes to the seller alone.
        address asset;      // an allowed token on this chain (a layer 2 payment token). The native coin is never accepted.
        uint256 amount;
        Purpose purpose;
        bytes32 ref;        // link or hash of the price agreement
        address createdBy;  // an owner of the token when it was made
        uint64 deadline;
        uint64 paidAt;
        Status status;
    }

    uint16 public constant FULL = 10000;

    IOwnershipRead public immutable ownership;
    address public admin;
    mapping(address => bool) public assetAllowed;                     // payment tokens the admin has listed. Nothing is allowed at the start.
    mapping(uint256 => uint256) public forcedPrice;                    // obligation record => price per 1% if the payer defaults
    mapping(uint256 => bool) public accepted;                          // obligation record => the payer agreed to it
    uint256 public nextRecord = 1;
    mapping(uint256 => Record) public records;
    mapping(uint256 => mapping(bytes32 => uint256)) public recordOf;   // token => reference => record (one reference, one record)
    mapping(address => bool) public isConsumer;                        // the Ownership and Offers contracts: they may mark a paid record used
    mapping(address => mapping(address => uint256)) public claimable; // owner => asset => amount owed to them
    mapping(uint256 => mapping(address => uint256)) public incomeTotal; // token => asset => ever paid in

    event AssetSet(address indexed asset, bool allowed);
    event AdminSet(address indexed admin);
    event RecordCreated(uint256 indexed recordId, uint256 indexed tokenId, address payer, address payTo, address asset, uint256 amount, Purpose purpose, bytes32 ref, uint64 deadline);
    event RecordCancelled(uint256 indexed recordId);
    event Paid(uint256 indexed recordId, uint256 indexed tokenId, address indexed payer, address asset, uint256 amount);
    event Income(uint256 indexed tokenId, address indexed payer, address asset, uint256 amount, Purpose purpose, bytes32 ref);
    event Credited(uint256 indexed tokenId, address indexed owner, address asset, uint256 amount, uint16 shareBps, uint256 recordId);
    event Withdrawn(address indexed owner, address indexed asset, uint256 amount);
    event Accepted(uint256 indexed recordId, address indexed payer);
    event ConsumerSet(address indexed who, bool on);
    event Used(uint256 indexed recordId, uint256 indexed tokenId, address indexed by);

    error NotAllowed(string why);

    uint256 private _lock = 1;
    modifier nonReentrant() {
        if (_lock != 1) revert NotAllowed("reentrant");
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(address ownership_, address admin_) {
        ownership = IOwnershipRead(ownership_);
        admin = admin_;
        emit AdminSet(admin_);
    }

    // ------------------------------------------------------------------------------------------ admin
    function setAdmin(address a) external {
        if (msg.sender != admin || a == address(0)) revert NotAllowed("not the admin");
        admin = a;
        emit AdminSet(a);
    }

    /// Only plain tokens (no fee on transfer, no freezing) should be listed. The deposit check below catches a fee.
    function setAsset(address asset, bool allowed) external {
        if (msg.sender != admin) revert NotAllowed("not the admin");
        if (asset == address(0)) revert NotAllowed("the native coin is not accepted");
        assetAllowed[asset] = allowed;
        emit AssetSet(asset, allowed);
    }

    // ------------------------------------------------------------------------------------------ price records
    /// An owner of the token records a price. The record does not decide who may agree to it: that is the Ownership
    /// Module's Authority Root. A record is only a statement of what is to be paid, by whom, and why.
    function createRecord(uint256 tokenId, address payer, address payTo, address asset, uint256 amount, Purpose purpose, bytes32 ref, uint64 days_)
        external returns (uint256 id)
    {
        if (purpose == Purpose.Obligation) revert NotAllowed("use createObligation");
        if (days_ == 0 || days_ > 365) revert NotAllowed("refused");
        return _create(tokenId, payer, payTo, asset, amount, purpose, ref, uint64(days_) * 1 days);
    }

    /// An OBLIGATION: an owner owes the other owners an amount by a date (a capital call, a fee, a contribution). The
    /// payer must accept it first. If it is accepted and the payer then misses the date, the owners at or above the
    /// buyout line may start a forced sale of the payer's whole share at the price per 1% written here, set in advance.
    function createObligation(uint256 tokenId, address payer, address asset, uint256 amount, bytes32 ref, uint64 dueInSeconds, uint256 forcedPricePerPct)
        external returns (uint256 id)
    {
        if (payer == address(0) || payer == msg.sender || ownership.sharesOf(tokenId, payer) == 0) revert NotAllowed("the payer must be another owner");
        if (forcedPricePerPct == 0) revert NotAllowed("a forced-sale price is required");
        if (dueInSeconds < 60 || dueInSeconds > 365 days) revert NotAllowed("refused");
        id = _create(tokenId, payer, address(0), asset, amount, Purpose.Obligation, ref, dueInSeconds);
        forcedPrice[id] = forcedPricePerPct;
    }

    /// The named payer agrees to the obligation, before its date. Without this it can never lead to a forced sale.
    function accept(uint256 id) external {
        Record storage r = records[id];
        if (r.purpose != Purpose.Obligation || r.status != Status.Open || block.timestamp > r.deadline) revert NotAllowed("nothing to accept");
        if (msg.sender != r.payer) revert NotAllowed("only the named payer accepts");
        accepted[id] = true;
        emit Accepted(id, msg.sender);
    }

    /// The facts the offers contract needs to start a forced sale: it is accepted, unpaid, and past its date.
    function breachOf(uint256 id) external view returns (uint256 tokenId, address payer, address asset, uint256 price, bool inDefault) {
        Record storage r = records[id];
        inDefault = r.purpose == Purpose.Obligation && accepted[id] && r.status == Status.Open && block.timestamp > r.deadline;
        return (r.tokenId, r.payer, r.asset, forcedPrice[id], inDefault);
    }

    /// True once an obligation has been paid, even late. The offers contract uses it to end a forced sale.
    function cured(uint256 id) external view returns (bool) { return records[id].status == Status.Paid; }

    function _create(uint256 tokenId, address payer, address payTo, address asset, uint256 amount, Purpose purpose, bytes32 ref, uint64 secs)
        private returns (uint256 id)
    {
        if (ownership.sharesOf(tokenId, msg.sender) == 0) revert NotAllowed("only an owner can record a price");
        if (ownership.held(tokenId)) revert NotAllowed("a hold is in force");
        if (!assetAllowed[asset]) revert NotAllowed("asset not allowed");
        if (amount == 0 || ref == bytes32(0)) revert NotAllowed("refused");
        if (purpose == Purpose.BuySell) {
            if (payTo == address(0) || ownership.sharesOf(tokenId, payTo) == 0) revert NotAllowed("a buy-sell price is paid to the seller, an owner");
        } else if (payTo != address(0)) revert NotAllowed("only a buy-sell price has a payee");
        uint256 old = recordOf[tokenId][ref];
        if (old != 0) {
            Status os = records[old].status;
            bool live = os == Status.Paid || os == Status.Used || (os == Status.Open && block.timestamp <= records[old].deadline);
            if (live) revert NotAllowed("reference already used");
        }
        id = nextRecord++;
        recordOf[tokenId][ref] = id;
        uint64 dl = uint64(block.timestamp + secs);
        records[id] = Record(tokenId, payer, payTo, asset, amount, purpose, ref, msg.sender, dl, 0, Status.Open);
        emit RecordCreated(id, tokenId, payer, payTo, asset, amount, purpose, ref, dl);
    }

    /// The creator may withdraw an unpaid record.
    function cancel(uint256 id) external {
        Record storage r = records[id];
        if (r.status != Status.Open) revert NotAllowed("not open");
        if (msg.sender != r.createdBy) revert NotAllowed("not the creator");
        r.status = Status.Cancelled;
        emit RecordCancelled(id);
    }

    /// Pay a record in full, once. The amount is split to the owners by their share now.
    function pay(uint256 id) external nonReentrant {
        Record storage r = records[id];
        if (r.status != Status.Open) revert NotAllowed("not open");
        if (block.timestamp > r.deadline && r.purpose != Purpose.Obligation) revert NotAllowed("the record has lapsed");   // an overdue obligation can still be paid: that cures the default
        if (r.payer != address(0) && msg.sender != r.payer) revert NotAllowed("not the named payer");
        if (ownership.held(r.tokenId)) revert NotAllowed("a hold is in force");
        r.status = Status.Paid;               // effects before any outside call
        r.paidAt = uint64(block.timestamp);
        r.payer = msg.sender;
        _deposit(r.asset, r.amount);
        emit Paid(id, r.tokenId, msg.sender, r.asset, r.amount);
        if (r.payTo != address(0)) {
            claimable[r.payTo][r.asset] += r.amount;
            emit Credited(r.tokenId, r.payTo, r.asset, r.amount, FULL, id);
        } else {
            _credit(r.tokenId, r.asset, r.amount, id);
        }
    }

    // ------------------------------------------------------------------------------------------ income
    /// Rental fees, licence fees, royalties: paid to the token, split to its owners by their share now.
    function payIncome(uint256 tokenId, address asset, uint256 amount, Purpose purpose, bytes32 ref) external nonReentrant {
        if (amount == 0) revert NotAllowed("refused");
        if (!assetAllowed[asset]) revert NotAllowed("asset not allowed");
        if (ownership.held(tokenId)) revert NotAllowed("a hold is in force");
        _deposit(asset, amount);
        incomeTotal[tokenId][asset] += amount;
        emit Income(tokenId, msg.sender, asset, amount, purpose, ref);
        _credit(tokenId, asset, amount, 0);
    }

    // ------------------------------------------------------------------------------------------ withdraw
    /// An owner pulls what they are owed. A hold does not freeze money already credited: it is theirs.
    function withdraw(address asset) external nonReentrant {
        uint256 amt = claimable[msg.sender][asset];
        if (amt == 0) revert NotAllowed("nothing owed");
        claimable[msg.sender][asset] = 0;
        IERC20(asset).safeTransfer(msg.sender, amt);
        emit Withdrawn(msg.sender, asset, amt);
    }

    // ------------------------------------------------------------------------------------------ the gate
    /// The one question the Ownership Module's payment gate asks. It also returns the terms, so the gate can check that
    /// what was paid matches what the owners approved: reference, asset and amount.
    function settled(uint256 id) external view returns (bool paid, uint256 tokenId, address asset, uint256 amount, bytes32 ref, Purpose purpose) {
        Record storage r = records[id];
        return (r.status == Status.Paid || r.status == Status.Used, r.tokenId, r.asset, r.amount, r.ref, r.purpose);
    }

    /// Admin lists the contracts that may mark a paid record as used (Ownership for a sale, Offers for a buy-sell).
    function setConsumer(address who, bool on) external {
        if (msg.sender != admin) revert NotAllowed("not the admin");
        isConsumer[who] = on;
        emit ConsumerSet(who, on);
    }

    /// The Ownership Module's payment gate, for a whole-token sale or a transfer. Finds the paid record for this reference,
    /// marks it used so one payment can never support two sales, and reverts if there is none.
    function consumeSale(uint256 tokenId, bytes32 ref) external {
        if (!isConsumer[msg.sender]) revert NotAllowed("not a consumer");
        uint256 id = recordOf[tokenId][ref];
        Record storage r = records[id];
        if (id == 0 || r.status != Status.Paid) revert NotAllowed("payment not settled");
        if (r.purpose != Purpose.Sale && r.purpose != Purpose.Assignment) revert NotAllowed("not a sale price record");
        r.status = Status.Used;
        emit Used(id, tokenId, msg.sender);
    }

    /// The Offers contract's gate for a buy-sell completion: the paid record must match the offer's terms exactly.
    function consumeBuySell(uint256 tokenId, bytes32 ref, address payTo, address asset, uint256 amount) external {
        if (!isConsumer[msg.sender]) revert NotAllowed("not a consumer");
        uint256 id = recordOf[tokenId][ref];
        Record storage r = records[id];
        if (id == 0 || r.status != Status.Paid) revert NotAllowed("payment not settled");
        if (r.purpose != Purpose.BuySell || r.payTo != payTo || r.asset != asset || r.amount != amount) revert NotAllowed("the paid record does not match the offer");
        r.status = Status.Used;
        emit Used(id, tokenId, msg.sender);
    }

    function lapsed(uint256 id) external view returns (bool) {
        Record storage r = records[id];
        return r.status == Status.Open && block.timestamp > r.deadline;
    }

    // ------------------------------------------------------------------------------------------ internals
    function _deposit(address asset, uint256 amount) private {
        IERC20 t = IERC20(asset);
        uint256 before = t.balanceOf(address(this));
        t.safeTransferFrom(msg.sender, address(this), amount);
        if (t.balanceOf(address(this)) - before != amount) revert NotAllowed("short payment (fee on transfer?)");
    }

    /// Credits each owner amount * share / 10,000. The rounding remainder goes to the largest holder, so the credits
    /// always add up to exactly the amount paid.
    function _credit(uint256 tokenId, address asset, uint256 amount, uint256 recordId) private {
        address[] memory o = ownership.getOwners(tokenId);
        if (o.length == 0) revert NotAllowed("no owners");
        uint16[] memory sh = new uint16[](o.length);
        uint256[] memory part = new uint256[](o.length);
        uint256 top = _split(tokenId, o, sh, part, amount);
        part[top] += amount - _sum(part);
        for (uint256 i = 0; i < o.length; i++) {
            if (part[i] == 0) continue;
            claimable[o[i]][asset] += part[i];
            emit Credited(tokenId, o[i], asset, part[i], sh[i], recordId);
        }
    }

    function _split(uint256 tokenId, address[] memory o, uint16[] memory sh, uint256[] memory part, uint256 amount) private view returns (uint256 top) {
        uint16 total;
        uint16 topShare;
        for (uint256 i = 0; i < o.length; i++) {
            sh[i] = ownership.sharesOf(tokenId, o[i]);
            total += sh[i];
            part[i] = (amount * sh[i]) / FULL;
            if (sh[i] > topShare) { topShare = sh[i]; top = i; }
        }
        if (total != FULL) revert NotAllowed("shares do not total 100%");
    }

    function _sum(uint256[] memory a) private pure returns (uint256 t) {
        for (uint256 i = 0; i < a.length; i++) t += a[i];
    }
}
