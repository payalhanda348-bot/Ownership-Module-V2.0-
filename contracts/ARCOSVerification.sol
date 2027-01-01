// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IVerification} from "./Common.sol";

/// @title ARCOS Verification Module (TEST DEPLOYMENT ONLY, not audited)
/// @notice Records who vouches for what. It does not check anyone's identity: KYC, appraisal and legal opinions
///         happen OFF-CHAIN, with the attester's own legal duties. What lands here is the attester's signed claim:
///         subject, attester, an evidence hash, an end date and a revoked flag. No personal data goes on-chain.
///
/// Subjects: Owner (a wallet), Token (a token id), Asset (the asset record the token points to) and
/// Rights claim (the claim to hold the rights over the work). The Ownership Module reads this LIVE before every change.
///
/// ASSET REGISTRY: one canonical record per asset reference. The first token minted for an asset is canonical; any later
/// token for the same asset is flagged as a duplicate and can never read as verified. An attester can flag an asset as fake.
/// The Ownership token keeps only the pointer (assetRef); the record lives here.
///
/// TEST MODE (testMode = true, Sepolia/Amoy): anyone may verify themselves, and a minted token is attested by the
/// "ARCOS Minter Check" automatically. STRICT MODE (testMode = false, the pilot): only attesters the admin has approved,
/// and only for the kinds allowed for that subject. The two are separate deployments; the mode cannot be changed.
contract ARCOSVerification is IVerification {
    enum Subject { Owner, Token, Asset, RightsClaim }

    struct Attestation {
        Subject subject;
        bytes32 key;          // Owner: the wallet. Token and RightsClaim: the token id. Asset: the asset reference.
        address by;
        bytes32 kind;         // what sort of attester: keccak256("KYC Provider"), "Law Firm", ... or "self" in test mode
        bytes32 evidence;     // link or hash of the evidence kept off-chain
        uint64 until;
        bool revoked;
    }

    uint64 public constant MAX_DAYS = 730;
    uint256 public constant MAX_PER_KEY = 32;           // attestations kept per subject, so reads stay cheap
    bytes32 public constant SELF = keccak256("self");
    bytes32 public constant MINTER_CHECK = keccak256("ARCOS Minter Check");

    bool public immutable testMode;
    address public admin;
    address public core;                                // the Ownership contract, set once
    Attestation[] private atts;                         // attestation id = index + 1
    mapping(uint8 => mapping(bytes32 => uint256[])) private byKey;
    mapping(address => bytes32) public attesterKind;    // 0 = not an attester
    mapping(uint8 => mapping(bytes32 => bool)) public allowedKind;   // subject => kind => allowed (strict mode)

    // asset registry
    mapping(bytes32 => uint256) public canonicalToken;  // assetRef => the first token minted for it
    mapping(uint256 => bytes32) public assetOfToken;
    mapping(uint256 => bool) public isDuplicate;
    mapping(bytes32 => bool) public isFake;

    event Attested(uint256 indexed attId, Subject indexed subject, bytes32 indexed key, address by, bytes32 kind, bytes32 evidence, uint64 until);
    event Revoked(uint256 indexed attId, address by);
    event AssetRegistered(bytes32 indexed assetRef, uint256 indexed tokenId, bool duplicate);
    event AssetFlaggedFake(bytes32 indexed assetRef, address by, bytes32 evidence);
    event AttesterSet(address indexed who, bytes32 kind);

    error NotAllowed(string why);

    constructor(bool testMode_) {
        testMode = testMode_;
        admin = msg.sender;
        // the starting table: which kinds of attester may vouch for which subject (as in the demo)
        _allow(Subject.Owner, "KYC Provider"); _allow(Subject.Owner, "Notary");
        _allow(Subject.Token, "ARCOS Minter Check");
        _allow(Subject.Asset, "Gallery or Appraiser"); _allow(Subject.Asset, "Inspector"); _allow(Subject.Asset, "Auditor");
        _allow(Subject.Asset, "Technical Auditor"); _allow(Subject.Asset, "Game Studio");
        _allow(Subject.RightsClaim, "Law Firm"); _allow(Subject.RightsClaim, "IP Registry");
    }

    function _allow(Subject s, string memory kind) private { allowedKind[uint8(s)][keccak256(bytes(kind))] = true; }

    // ================================================================ administration (never touches a token)
    function setCore(address core_) external {
        if (msg.sender != admin) revert NotAllowed("only the admin");
        if (core != address(0)) revert NotAllowed("the token contract is already set");
        core = core_;
    }
    function setAttester(address who, bytes32 kind) external {
        if (msg.sender != admin) revert NotAllowed("only the admin");
        attesterKind[who] = kind;
        emit AttesterSet(who, kind);
    }
    function setAllowedKind(Subject s, bytes32 kind, bool on) external {
        if (msg.sender != admin) revert NotAllowed("only the admin");
        allowedKind[uint8(s)][kind] = on;
    }
    function setAdmin(address a) external {
        if (msg.sender != admin) revert NotAllowed("only the admin");
        admin = a;
    }

    // ================================================================ attest and revoke
    /// Record a claim. Test mode: anyone, for anything (the claim is marked "self" unless they are a listed attester).
    /// Strict mode: only a listed attester, and only for a subject its kind is allowed to vouch for.
    function attest(Subject s, bytes32 key, bytes32 evidence, uint64 validDays) external returns (uint256 attId) {
        if (evidence == bytes32(0)) revert NotAllowed("an attestation needs evidence (a link or hash)");
        if (validDays == 0 || validDays > MAX_DAYS) revert NotAllowed("valid for 1 to 730 days");
        bytes32 kind = attesterKind[msg.sender];
        if (kind == bytes32(0)) {
            if (!testMode) revert NotAllowed("only an approved attester can attest");
            kind = SELF;
        } else if (!(testMode || allowedKind[uint8(s)][kind])) {
            revert NotAllowed("this kind of attester cannot vouch for that subject");
        }
        attId = _record(s, key, msg.sender, kind, evidence, validDays);
    }

    function _record(Subject s, bytes32 key, address by, bytes32 kind, bytes32 evidence, uint64 validDays) private returns (uint256 attId) {
        if (byKey[uint8(s)][key].length >= MAX_PER_KEY) revert NotAllowed("too many attestations for this subject");
        atts.push(Attestation(s, key, by, kind, evidence, uint64(block.timestamp) + validDays * 1 days, false));
        attId = atts.length;
        byKey[uint8(s)][key].push(attId);
        emit Attested(attId, s, key, by, kind, evidence, atts[attId - 1].until);
    }

    /// Only the attester who made a claim can revoke it.
    function revoke(uint256 attId) external {
        if (attId == 0 || attId > atts.length) revert NotAllowed("no such attestation");
        Attestation storage a = atts[attId - 1];
        if (a.by != msg.sender) revert NotAllowed("only the attester can revoke this");
        a.revoked = true;
        emit Revoked(attId, msg.sender);
    }

    /// An approved Asset attester says an asset record is fake. Reads as unverified until the token is replaced.
    function flagFake(bytes32 assetRef, bytes32 evidence) external {
        bytes32 kind = attesterKind[msg.sender];
        if (kind == bytes32(0) || !allowedKind[uint8(Subject.Asset)][kind]) revert NotAllowed("only an asset attester can flag a fake");
        if (evidence == bytes32(0)) revert NotAllowed("flagging needs evidence");
        isFake[assetRef] = true;
        emit AssetFlaggedFake(assetRef, msg.sender, evidence);
    }

    // ================================================================ the token's side of the registry
    function onMint(uint256 id, address, bytes32 assetRef) external {
        if (msg.sender != core) revert NotAllowed("only the token contract");
        assetOfToken[id] = assetRef;
        bool dup = canonicalToken[assetRef] != 0;
        if (dup) isDuplicate[id] = true; else canonicalToken[assetRef] = id;
        emit AssetRegistered(assetRef, id, dup);
        // test mode: the minter check is automatic (the token contract minted it, so it is a real ARCOS token)
        if (testMode) _record(Subject.Token, bytes32(id), address(this), MINTER_CHECK, assetRef, 365);
    }

    // ================================================================ what the Ownership Module reads (computed, never stored)
    function _ok(Subject s, bytes32 key) private view returns (bool) {
        uint256[] storage ids = byKey[uint8(s)][key];
        for (uint256 i = 0; i < ids.length; i++) {
            Attestation storage a = atts[ids[i] - 1];
            if (!a.revoked && block.timestamp < a.until) return true;
        }
        return false;
    }
    function ownerOk(address who) external view returns (bool) { return _ok(Subject.Owner, bytes32(uint256(uint160(who)))); }
    function tokenOk(uint256 id) external view returns (bool) { return _ok(Subject.Token, bytes32(id)); }
    function rightsOk(uint256 id) external view returns (bool) { return _ok(Subject.RightsClaim, bytes32(id)); }
    function assetOk(uint256 id) external view returns (bool) {
        bytes32 ref = assetOfToken[id];
        if (ref == bytes32(0) || isDuplicate[id] || isFake[ref] || canonicalToken[ref] != id) return false;
        return _ok(Subject.Asset, ref);
    }

    // ================================================================ reads for the portal
    function attestationCount() external view returns (uint256) { return atts.length; }
    function getAttestation(uint256 attId) external view returns (Attestation memory a, bool inForce) {
        a = atts[attId - 1];
        inForce = !a.revoked && block.timestamp < a.until;
    }
    function attestationIds(Subject s, bytes32 key) external view returns (uint256[] memory) { return byKey[uint8(s)][key]; }
}
