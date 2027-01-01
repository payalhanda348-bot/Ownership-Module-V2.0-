// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {AuthorityRoot} from "./AuthorityRoot.sol";
import {IAgreements, IRights, IVerification, IMetadata, IOffers, ISaleGate, Flags} from "./Common.sol";

/// @title ARCOS Ownership Module V1.7: the token and Domain A (TEST DEPLOYMENT ONLY, not audited)
/// @notice The contract IS the ERC-721. Every transfer, mint-to-other and burn path reverts unless the
///         TRANSFER LOCK is opened, and only this contract's own code opens it, only while it carries out a
///         change the Authority Root has approved. The Authority Root's COMMIT GATE (invariants tested on the
///         proposed state, revert if any breaks) is a different thing.
///
/// The module is five contracts:
///   ARCOSOwnership (this)  A  Ownership: interests in basis points, threshold, lifecycle, the token
///   ARCOSAgreements        B  Rental, custody, delegation
///   ARCOSRights            C  Copyright, trademark, patent, design: holders, licences, assignments, Attached mode
///   ARCOSVerification         Owner, token, asset and rights-claim attestations; the asset registry
/// Ownership state is written only here, so Agreements and Rights can never change an owner.
/// Verification is READ, live, before every change. They cannot write anything here.
///
/// TWO DIFFERENT THINGS, KEPT APART: the token holder (`ownerOf`, one address, no authority of its own, a
/// representative who must always be one of the interest-holders) and the ownership interests (a recorded split
/// in basis points, not tokens). Authority comes from the interests.
contract ARCOSOwnership is ERC721, EIP712, AuthorityRoot {
    enum Life { Minted, Active, Ended }

    struct Token {
        Life life;
        uint16 th;                // ordinary threshold in bps: approvers must hold MORE than this
        uint16 rules;             // the rules version this token is pinned to (17 = V1.7). Never changed by an upgrade.
        uint64 vA;                // version of domain A
        bytes32 assetRef;         // a POINTER into the Verification module's asset registry. The record lives there.
        address[] owners;
    }

    struct Sale { bytes32 ref; address to; uint64 time; }

    uint16 public constant RULES = 20;
    uint16 public constant FULL = 10000;
    uint16 public constant DEFAULT_TH = 5000;
    uint16 public constant STRICT_FLOOR = 6600;       // irreversible or rule-changing actions: more than max(threshold, 66%)
    uint256 public constant MAX_OWNERS = 20;          // pilot cap: keeps every loop bounded

    bytes32 public constant A_ACTIVATE = keccak256("activate");
    bytes32 public constant A_SHARE    = keccak256("shareOwnership");   // the giver and the receiver both approve
    bytes32 public constant A_XFER     = keccak256("transferToken");    // a sole owner moves everything
    bytes32 public constant A_TERMS    = keccak256("setThreshold");
    bytes32 public constant A_RETIRE   = keccak256("retire");
    bytes32 public constant A_SELL     = keccak256("sellToken");        // the whole shared token: every owner approves
    // Extension actions: only the extension contract may start these. The rule for each lives there.
    bytes32 public constant A_OFFER    = keccak256("buySellOffer");     // an offer opens (writes A, so stale requests fail)
    bytes32 public constant A_BUYOUT   = keccak256("buyout");           // a paid buy-sell offer moves the seller's whole share
    bytes32 public constant A_RECOVER  = keccak256("recoverKey");       // a guardian recovery moves one owner's claim to a new key
    bytes32 private constant APPROVAL_TYPEHASH = keccak256(
        "Approval(address target,uint256 id,bytes32 action,bytes32 dataHash,uint64 vA,uint64 vB,uint64 vC,uint256 deadline)"
    );

    address public admin;
    IVerification public immutable verification;
    bool public immutable openMint;            // testnet: anyone may mint. Otherwise only the admin.
    uint256 public immutable maxTokens;        // pilot cap on tokens ever minted, 0 = no cap
    uint256 public immutable maxPerWallet;     // faucet cap: tokens one wallet may mint, 0 = no cap
    uint256 public nextId = 1;
    bool private transferOpen;                 // THE TRANSFER LOCK: closed (false) by default
    IAgreements public agreements;
    address public ext;                         // the Ownership Module's extension contract: buy-sell offers, guardian recovery, token description
    ISaleGate public settlement;                // the payment gate: zero = no gate (earlier behaviour)
    IRights public rights;

    mapping(uint256 => Token) private tokens;
    mapping(uint256 => mapping(address => uint16)) public sharesOf;
    mapping(address => uint256) public mintedBy;
    mapping(uint256 => Sale) public lastSale;       // the latest sale terms reference, kept for the owners' proceeds

    // ---- the recovery box: holds (guardian recovery of a lost key is designed in the demo, not built here)
    struct Hold { address by; uint64 until; uint8 kind; }          // kind: 0 succession, 1 dispute
    mapping(address => bool) public isAuthority;                   // approved by the admin, for example a court
    mapping(uint256 => Hold) public holdOf;                        // one hold per token at a time
    event AuthoritySet(address indexed who, bool approved);
    event HoldPlaced(uint256 indexed tokenId, uint8 kind, address indexed by, bytes32 ref, bytes32 reasonRef, uint64 until);
    event HoldLifted(uint256 indexed tokenId, address indexed by);

    event Locked(uint256 tokenId);                  // ERC-5192: standard transfers are locked, changes go through the module
    event SaleRecorded(uint256 indexed tokenId, address indexed to, bytes32 ref);

    error WrongStage(Life stage);
    error IsSuspended();

    constructor(address verification_, bool openMint_, uint256 maxTokens_, uint256 maxPerWallet_)
        ERC721("ARCOS Ownership", "ARCOS") EIP712("ARCOS Ownership", "1")
    {
        admin = msg.sender;
        verification = IVerification(verification_);
        openMint = openMint_;
        maxTokens = maxTokens_;
        maxPerWallet = maxPerWallet_;
    }

    /// One-time wiring of the other two contracts. Only the admin, only once.
    function setModules(address agreements_, address rights_) external {
        if (msg.sender != admin) revert NotAllowed("only the admin");
        if (address(agreements) != address(0)) revert NotAllowed("modules already set");
        agreements = IAgreements(agreements_);
        rights = IRights(rights_);
    }
    function setAdmin(address a) external {
        if (msg.sender != admin) revert NotAllowed("only the admin");
        admin = a;
    }

    // ================================================================ the recovery box: holds
    /// A hold stops every action on one token while a succession or a dispute is settled outside the chain.
    /// It can only STOP: it never changes an owner, a share or an agreement. 1 to 365 days, lapses by itself.
    function setAuthority(address who, bool approved) external {
        if (msg.sender != admin) revert NotAllowed("only the admin");
        isAuthority[who] = approved;
        emit AuthoritySet(who, approved);
    }
    function placeHold(uint256 id, uint8 kind, bytes32 ref, bytes32 reasonRef, uint64 days_) external {
        if (!isAuthority[msg.sender] || held(id) || kind > 1 || days_ == 0 || days_ > 365 || ref == 0 || reasonRef == 0) {
            revert NotAllowed("refused");
        }
        uint64 until = uint64(block.timestamp) + days_ * 1 days;
        holdOf[id] = Hold(msg.sender, until, kind);
        emit HoldPlaced(id, kind, msg.sender, ref, reasonRef, until);
    }
    /// Only the authority that placed it.
    function liftHold(uint256 id) external {
        if (holdOf[id].by != msg.sender) revert NotAllowed("not the placer");
        holdOf[id].until = 0;
        emit HoldLifted(id, msg.sender);
    }
    function held(uint256 id) public view returns (bool) { return block.timestamp < holdOf[id].until; }

    // ================================================================ the transfer lock
    function _update(address to, uint256 tokenId, address auth) internal override returns (address) {
        if (!transferOpen) revert NotAllowed("transfers only through the Ownership Module");
        return super._update(to, tokenId, auth);
    }

    // ================================================================ minting (outside the root: no state yet)
    /// @param holders who holds copyright, trademark, patent and design from the start (0 = unclaimed)
    /// @param assetRef pointer to the asset record in the Verification registry (a hash of the asset's content or identity)
    /// @param attached the token's Rights mode, fixed from here: true = Attached (rights can be assigned to the token owners), false = Separate
    function mint(address to, address[4] calldata holders, bytes32 assetRef, bool attached) external returns (uint256 id) {
        if (!openMint && msg.sender != admin) revert NotAllowed("minting is restricted");
        if (address(rights) == address(0)) revert NotAllowed("modules are not set");
        if (maxTokens != 0 && nextId > maxTokens) revert NotAllowed("pilot cap reached");
        if (maxPerWallet != 0 && mintedBy[msg.sender] >= maxPerWallet) revert NotAllowed("wallet mint limit reached");
        if (to == address(0) || to == address(this)) revert NotAllowed("invalid recipient");
        if (assetRef == bytes32(0)) revert NotAllowed("asset record needed");
        mintedBy[msg.sender] += 1;
        id = nextId++;
        transferOpen = true;
        _mint(to, id);
        transferOpen = false;
        Token storage tk = tokens[id];
        tk.th = DEFAULT_TH;
        tk.rules = RULES;
        tk.vA = 1;
        tk.assetRef = assetRef;
        tk.owners.push(to);
        sharesOf[id][to] = FULL;
        verification.onMint(id, to, assetRef);
        rights.init(id, holders, attached);
        address[] memory a = new address[](1);
        a[0] = to;
        emit Transition(id, "mint", a, DA, _versions(id));
        emit Locked(id);
    }

    // ================================================================ public actions: all call the one root
    function _one(address a) private pure returns (address[] memory r) { r = new address[](1); r[0] = a; }

    function activate(uint256 id, uint64[3] calldata v) external { _execute(id, A_ACTIVATE, "", v, _one(msg.sender)); }
    function retire(uint256 id, uint64[3] calldata v) external { _execute(id, A_RETIRE, "", v, _one(msg.sender)); }
    function setThreshold(uint256 id, uint64[3] calldata v, uint16 bps) external {
        _execute(id, A_TERMS, abi.encode(bps), v, _one(msg.sender));
    }
    /// A sole owner moves everything to one new owner. `saleRef` is optional (terms of the sale or gift).
    function transferToken(uint256 id, uint64[3] calldata v, address to, bytes32 saleRef) external {
        _execute(id, A_XFER, abi.encode(to, saleRef), v, _one(msg.sender));
    }

    /// Joint approval: several parties sign the same request (EIP-712, any wallet incl. contract wallets via ERC-1271),
    /// and anyone submits it. Used for sharing (the giver AND the receiver sign), a sale of the whole shared token
    /// (EVERY owner signs) and any change that needs owners above a threshold. The signatures bind the versions
    /// read and the contract, so they die the moment those change and cannot be replayed elsewhere.
    ///   shareOwnership data = abi.encode(address from, address to, uint16 bps)
    ///   sellToken      data = abi.encode(address to, bytes32 saleRef)
    function executeJoint(
        uint256 id, bytes32 action, bytes calldata data, uint64[3] calldata v, uint256 deadline,
        address[] calldata signers, bytes[] calldata sigs
    ) external {
        if (!_isA(action)) revert NotAllowed("not a joint action");
        if (!verifyJoint(address(this), id, action, data, v, deadline, signers, sigs)) revert NotAllowed("approvals not valid");
        _execute(id, action, data, v, signers);
    }

    /// Used by this contract and by the Agreements and Rights modules to check a set of signatures.
    function verifyJoint(
        address target, uint256 id, bytes32 action, bytes calldata data, uint64[3] calldata v,
        uint256 deadline, address[] calldata signers, bytes[] calldata sigs
    ) public view returns (bool) {
        if (block.timestamp > deadline || signers.length == 0 || signers.length != sigs.length) return false;
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(
            APPROVAL_TYPEHASH, target, id, action, keccak256(data), v[0], v[1], v[2], deadline
        )));
        for (uint256 i = 0; i < signers.length; i++) {
            if (!SignatureChecker.isValidSignatureNow(signers[i], digest, sigs[i])) return false;
        }
        return true;
    }

    // ---- ERC-5192 (minimal): standard transfers are locked; ownership changes only through the module ----
    function locked(uint256 id) external view returns (bool) { _requireOwned(id); return true; }

    // ================================================================ the hooks (Domain A rules)
    function _version(uint256 id, uint8 d) internal view override returns (uint64) {
        if (d == 0) return tokens[id].vA;
        return d == 1 ? agreements.version(id) : rights.version(id);
    }
    function _versions(uint256 id) internal view override returns (uint64[3] memory v) {
        v[0] = tokens[id].vA;
        v[1] = agreements.version(id);
        v[2] = rights.version(id);
    }
    /// The root bumps each domain a commit wrote. A is mine; B and C live in their own contracts and are raised
    /// through them, in this same transaction, so every domain a change touched rises together or not at all.
    function _bump(uint256 id, uint8 d) internal override {
        if (d == 0) tokens[id].vA += 1;
        else if (d == 1) agreements.bump(id);
        else rights.bump(id);
    }

    function _isA(bytes32 a) private pure returns (bool) {
        return a == A_ACTIVATE || a == A_SHARE || a == A_XFER || a == A_TERMS || a == A_RETIRE || a == A_SELL || a == A_OFFER || a == A_BUYOUT || a == A_RECOVER;
    }

    /// What each action reads. Activating and setting the threshold read only A. Moving the holder can end agreements
    /// (B) and can move an attached right (C), so those actions read B, and C when a right is attached and effective.
    /// Retiring checks that nothing is live in B or C.
    function _reads(uint256 id, bytes32 a, bytes memory) internal view override returns (uint8 r) {
        if (a == A_ACTIVATE || a == A_TERMS || a == A_OFFER) return DA;
        if (a == A_RETIRE) return DA | DB | DC;
        r = DA | DB;
        if (rights.anyEffective(id)) r |= DC;
    }

    function _sum(uint256 id, address[] memory ap) internal view returns (uint16 s) {
        uint256 t;
        for (uint256 i = 0; i < ap.length; i++) {
            for (uint256 j = 0; j < i; j++) if (ap[i] == ap[j]) revert NotAllowed("duplicate approver");
            t += sharesOf[id][ap[i]];
        }
        s = uint16(t);
    }
    function _has(address[] memory ap, address who) private pure returns (bool) {
        for (uint256 i = 0; i < ap.length; i++) if (ap[i] == who) return true;
        return false;
    }
    function _newOwnerOk(address to) private view {
        if (!verification.ownerOk(to)) revert NotAllowed("new owner must be verified");
    }
    function _strict(uint16 th) private pure returns (uint16) { return th > STRICT_FLOOR ? th : STRICT_FLOOR; }

    /// Steps 2 and 3. Always evaluated on the state before the change.
    ///   share: the giver and the receiver both consent. No threshold: each owner's interest is their own.
    ///   sell:  every owner approves, each for their own percentage.
    ///   threshold and retire: strict, more than max(threshold, 66%).   everything else: more than the threshold.
    function _authority(uint256 id, address[] memory ap, bytes32 a, bytes memory data)
        internal view override returns (Decision memory d)
    {
        Token storage tk = tokens[id];
        if (ap.length == 0) { d.why = "nobody approves"; return d; }
        if (!_isA(a)) { d.why = "not an ownership action"; return d; }
        uint16 held = _sum(id, ap);
        d.shape = Shape.Independent;
        d.held = held;
        if (a == A_SHARE) {
            (address from, address to, ) = abi.decode(data, (address, address, uint16));
            d.ok = _has(ap, from) && _has(ap, to);
            if (!d.ok) d.why = "giver and receiver must approve";
            return d;
        }
        if (a == A_OFFER || a == A_BUYOUT || a == A_RECOVER) {          // the extension has judged its own rule; the actor must be an owner
            d.ok = held > 0;
            if (!d.ok) d.why = "the actor holds no share";
            return d;
        }
        if (a == A_SELL) {
            d.required = FULL - 1;
            d.ok = held == FULL;                              // every owner is in the list
            return d;
        }
        d.required = (a == A_RETIRE || a == A_TERMS) ? _strict(tk.th) : tk.th;
        d.ok = held > d.required;
    }

    function _delegation(uint256, address[] memory, bytes32, bytes memory) internal pure override returns (string memory) { return ""; }

    /// Step 5a. External inputs (read live from Verification and Recovery) and stage rules.
    function _lifecycle(uint256 id, address[] memory ap, bytes32 a) internal view override {
        Token storage tk = tokens[id];
        if (tk.life == Life.Ended) revert WrongStage(Life.Ended);
        if (_flags(id) & Flags.SUSPEND != 0) revert IsSuspended();
        if (tk.life == Life.Active && a == A_ACTIVATE) revert WrongStage(Life.Active);
        if (!_ownersVerified(id, ap)) revert NotAllowed("approver must be verified");
        if ((a == A_SHARE || a == A_XFER || a == A_SELL || a == A_OFFER) && ext != address(0) && IOffers(ext).isOpen(id))
            revert NotAllowed("a buy-sell offer is open");
    }

    /// Step 5b.
    function _preconditions(uint256 id, address[] memory, bytes32 a, bytes memory data) internal view override {
        Token storage tk = tokens[id];
        if (a == A_SHARE || a == A_BUYOUT || a == A_RECOVER) {
            (address from, address to, uint16 bps) = abi.decode(data, (address, address, uint16));
            if (to == from || to == address(0) || to == address(this)) revert NotAllowed("invalid recipient");
            if (bps == 0 || bps > sharesOf[id][from]) revert NotAllowed("amount exceeds giver share");
            if (sharesOf[id][to] == 0 && tk.owners.length >= MAX_OWNERS) revert NotAllowed("too many owners");
            _newOwnerOk(to);
        } else if (a == A_XFER) {
            (address to, ) = abi.decode(data, (address, bytes32));
            if (tk.owners.length != 1) revert NotAllowed("co-owners exist");
            if (to == address(0) || to == address(this) || to == tk.owners[0]) revert NotAllowed("invalid recipient");
            _newOwnerOk(to);
        } else if (a == A_SELL) {
            (address to, bytes32 ref) = abi.decode(data, (address, bytes32));
            if (tk.owners.length < 2) revert NotAllowed("shared tokens only");
            if (ref == bytes32(0)) revert NotAllowed("sale terms reference needed");
            if (to == address(0) || to == address(this)) revert NotAllowed("invalid recipient");
            if (sharesOf[id][to] != 0) revert NotAllowed("buyer already an owner");
            _newOwnerOk(to);
        } else if (a == A_TERMS) {
            uint16 bps = abi.decode(data, (uint16));
            if (tk.owners.length < 2) revert NotAllowed("shared tokens only");
            if (bps < 100 || bps > 9900) revert NotAllowed("threshold must be 1 to 99%");
        } else if (a == A_RETIRE) {
            if (agreements.hasOpen(id) || rights.hasOpen(id)) revert NotAllowed("end live agreements first");
        }
    }

    /// Step 5c. Writes the proposed state and reports what it wrote. The invariants then test it; a revert undoes all of it.
    function _apply(uint256 id, address[] memory, bytes32 a, bytes memory data) internal override returns (uint8 w) {
        Token storage tk = tokens[id];
        w = DA;
        if (a == A_ACTIVATE) tk.life = Life.Active;
        else if (a == A_RETIRE) tk.life = Life.Ended;
        else if (a == A_TERMS) tk.th = abi.decode(data, (uint16));
        else if (a == A_SHARE || a == A_BUYOUT || a == A_RECOVER) {
            w |= _doShare(id, data);
            if (a == A_RECOVER && agreements.onHolderChanged(id)) w |= DB;   // agreements that do not follow the token, and every delegation, end
        }
        else if (a == A_XFER) w |= _doXfer(id, data);
        else if (a == A_SELL) w |= _doSell(id, data);
    }

    function _doShare(uint256 id, bytes memory data) private returns (uint8) {
        (address from, address to, uint16 bps) = abi.decode(data, (address, address, uint16));
        Token storage tk = tokens[id];
        if (sharesOf[id][to] == 0) tk.owners.push(to);
        sharesOf[id][from] -= bps;
        sharesOf[id][to] += bps;
        address[] storage o = tk.owners;
        uint256 i = 0;
        while (i < o.length) {
            if (sharesOf[id][o[i]] == 0) { o[i] = o[o.length - 1]; o.pop(); } else { i++; }
        }
        if (getApproved(id) != address(0)) _approve(address(0), id, address(0), false);   // old approvals die with the old split
        return _followHolder(id);
    }

    function _doXfer(uint256 id, bytes memory data) private returns (uint8) {
        (address to, bytes32 ref) = abi.decode(data, (address, bytes32));
        Token storage tk = tokens[id];
        sharesOf[id][tk.owners[0]] = 0;
        sharesOf[id][to] = FULL;
        tk.owners[0] = to;
        _recordSale(id, to, ref);
        return _followHolder(id);
    }

    function _doSell(uint256 id, bytes memory data) private returns (uint8) {
        (address to, bytes32 ref) = abi.decode(data, (address, bytes32));
        Token storage tk = tokens[id];
        for (uint256 i = 0; i < tk.owners.length; i++) sharesOf[id][tk.owners[i]] = 0;
        delete tk.owners;
        tk.owners.push(to);
        sharesOf[id][to] = FULL;
        _recordSale(id, to, ref);
        return _followHolder(id);
    }

    function _recordSale(uint256 id, address to, bytes32 ref) private {
        if (address(settlement) != address(0)) settlement.consumeSale(id, ref);   // the payment gate: a paid price record for this reference, used once
        if (ref == bytes32(0)) return;
        lastSale[id] = Sale(ref, to, uint64(block.timestamp));
        emit SaleRecorded(id, to, ref);
    }

    /// The token holder is a representative: it stays while it still holds an interest. If it no longer does,
    /// it moves to the owner above the threshold, else to the largest owner. When it moves, agreements that do
    /// not follow the token end (B is written) and an attached right changes hands (C is written).
    function _followHolder(uint256 id) private returns (uint8 w) {
        address nh = _pickHolder(id);
        if (nh != ownerOf(id)) {
            transferOpen = true;
            _update(nh, id, address(0));
            transferOpen = false;
            if (agreements.onHolderChanged(id)) w |= DB;
            if (rights.onHolderChanged(id)) w |= DC;
        }
    }

    function _pickHolder(uint256 id) private view returns (address) {
        address cur = ownerOf(id);
        if (sharesOf[id][cur] > 0) return cur;
        Token storage tk = tokens[id];
        address best = tk.owners[0];
        for (uint256 i = 0; i < tk.owners.length; i++) {
            address o = tk.owners[i];
            if (sharesOf[id][o] > tk.th) return o;
            if (sharesOf[id][o] > sharesOf[id][best]) best = o;
        }
        return best;
    }

    /// Step 5d. The commit gate's tests, run on the proposed state.
    function _invariants(uint256 id) internal view override {
        Token storage tk = tokens[id];
        uint256 total;
        for (uint256 i = 0; i < tk.owners.length; i++) total += sharesOf[id][tk.owners[i]];
        if (total != FULL) revert InvariantBroken("shares total 100%");
        if (sharesOf[id][ownerOf(id)] == 0) revert InvariantBroken("the token holder is always an interest-holder");
    }

    function _actionName(bytes32 a) internal pure override returns (string memory) {
        if (a == A_ACTIVATE) return "activate";
        if (a == A_SHARE) return "shareOwnership";
        if (a == A_XFER) return "transferToken";
        if (a == A_SELL) return "sellToken";
        if (a == A_TERMS) return "setThreshold";
        if (a == A_OFFER) return "buySellOffer";
        if (a == A_BUYOUT) return "buyout";
        if (a == A_RECOVER) return "recoverKey";
        return "retire";
    }

    // ================================================================ computed reads (never stored)
    function versionA(uint256 id) external view returns (uint64) { return tokens[id].vA; }
    function versions(uint256 id) external view returns (uint64 a, uint64 b, uint64 c) {
        uint64[3] memory v = _versions(id);
        return (v[0], v[1], v[2]);
    }
    function lifeInfo(uint256 id) external view returns (uint8 life, uint8 flags_) {
        return (uint8(tokens[id].life), _flags(id));
    }
    function threshold(uint256 id) external view returns (uint16 ordinary, uint16 strict) {
        uint16 th = tokens[id].th;
        return (th, _strict(th));
    }
    function assetRefOf(uint256 id) external view returns (bytes32) { return tokens[id].assetRef; }

    function flags(uint256 id) external view returns (uint8) { return _flags(id); }
    /// Live from the Verification and Recovery modules. Nothing is stored here.
    function _flags(uint256 id) internal view returns (uint8 f) {
        if (!verification.tokenOk(id)) f |= Flags.TOKEN;
        if (!verification.assetOk(id)) f |= Flags.ASSET;
        if (!verification.rightsOk(id)) f |= Flags.RIGHTS;
        if (held(id)) f |= Flags.FROZEN;
    }
    function getOwners(uint256 id) external view returns (address[] memory) { return tokens[id].owners; }

    function _ownersVerified(uint256 id, address[] memory ap) internal view returns (bool) {
        for (uint256 i = 0; i < ap.length; i++) {
            if (sharesOf[id][ap[i]] > 0 && !verification.ownerOk(ap[i])) return false;
        }
        return true;
    }
    function ownersVerified(uint256 id, address[] calldata ap) external view returns (bool) { return _ownersVerified(id, ap); }

    function supportsInterface(bytes4 i) public view override returns (bool) {
        return i == 0xb45a3c0e || super.supportsInterface(i);   // ERC-5192 (ERC-165 and ERC-721 come from the base)
    }

    /// Live, on-chain description for marketplaces and explorers. It is built in a separate contract so this one stays under the size limit.
    /// Admin wires the extension and the payment gate (zero settlement = no gate).
    function setExtensions(address ext_, address settlement_) external {
        if (msg.sender != admin) revert NotAllowed("admin only");
        ext = ext_; settlement = ISaleGate(settlement_);
    }
    /// The only way the extension acts on a token: through the same Authority Root path as every other change.
    ///   buyout and recoverKey data = abi.encode(address from, address to, uint16 bps)
    function moduleAction(uint256 id, bytes32 a, bytes calldata data, uint64[3] calldata v, address who) external {
        if (msg.sender != ext) revert NotAllowed("extension only");
        if (a != A_OFFER && a != A_BUYOUT && a != A_RECOVER) revert NotAllowed("not a module action");
        _execute(id, a, data, v, _one(who));
    }
    function tokenURI(uint256 id) public view override returns (string memory) {
        _requireOwned(id);
        return IMetadata(ext).uri(id);
    }
}
