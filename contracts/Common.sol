// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Scope classes: an owner cannot hand over a rights-holder action, and the rights holder cannot hand over an owner action.
library Scopes {
    bytes32 internal constant LICENCES  = keccak256("grant licences");
    bytes32 internal constant ROYALTIES = keccak256("collect royalties");
    bytes32 internal constant LIST      = keccak256("list for sale");
    bytes32 internal constant DISPLAY   = keccak256("display");
    bytes32 internal constant MANAGE    = keccak256("manage");
    bytes32 internal constant APP       = keccak256("use in an app");
    bytes32 internal constant VOTE      = keccak256("vote in governance");
    bytes32 internal constant AIRDROP   = keccak256("claim airdrops");
    bytes32 internal constant OPERATE   = keccak256("operate the asset");
    bytes32 internal constant WORLDWIDE = keccak256("Worldwide");

    function isOwnerScope(bytes32 s) internal pure returns (bool) {
        return s == LIST || s == DISPLAY || s == MANAGE || s == APP || s == VOTE || s == AIRDROP || s == OPERATE;
    }
    function isRightsScope(bytes32 s) internal pure returns (bool) { return s == LICENCES || s == ROYALTIES; }
}

/// Bits of the flags the token reports, read LIVE from the Verification module and the holds (nothing is stored).
library Flags {
    uint8 internal constant TOKEN   = 0x02;   // the token is not verified
    uint8 internal constant ASSET   = 0x04;   // the asset is not verified, or is a duplicate or flagged fake
    uint8 internal constant RIGHTS  = 0x08;   // the rights claim is not verified (blocks work-side actions only)
    uint8 internal constant FROZEN  = 0x10;   // a Recovery hold is in force
    uint8 internal constant SUSPEND = 0x16;   // any of token, asset, held: nothing can change
}

/// What the Ownership contract reads from the Verification module.
interface IVerification {
    function ownerOk(address who) external view returns (bool);
    function tokenOk(uint256 id) external view returns (bool);
    function assetOk(uint256 id) external view returns (bool);
    function rightsOk(uint256 id) external view returns (bool);
    /// Called by the token at mint: records the pointer from the token to its asset record, and flags a duplicate.
    function onMint(uint256 id, address owner, bytes32 assetRef) external;
}

/// What the Agreements and Rights modules read from the Ownership contract (the token).
interface ICore {
    function versionA(uint256 id) external view returns (uint64);
    /// life: 0 Minted, 1 Active, 2 Ended. flags: see Flags.
    function lifeInfo(uint256 id) external view returns (uint8 life, uint8 flags);
    function sharesOf(uint256 id, address who) external view returns (uint16);
    function threshold(uint256 id) external view returns (uint16 ordinary, uint16 strict);
    function ownerOf(uint256 id) external view returns (address);
    function rights() external view returns (address);
    /// True if every approver who holds an ownership interest is verified as an owner.
    function ownersVerified(uint256 id, address[] calldata approvers) external view returns (bool);
    function verifyJoint(
        address target, uint256 id, bytes32 action, bytes calldata data, uint64[3] calldata v,
        uint256 deadline, address[] calldata signers, bytes[] calldata sigs
    ) external view returns (bool);
}

/// What the Ownership contract calls on the Agreements module.
interface IAgreements {
    /// The token's holder changed. Agreements that do not follow the token end. True if any ended (B was written).
    function onHolderChanged(uint256 id) external returns (bool ended);
    /// Raise B's version once. Only the token, only as part of a commit that wrote B.
    function bump(uint256 id) external;
    function hasOpen(uint256 id) external view returns (bool);
    function version(uint256 id) external view returns (uint64);
    /// Read-only view of the current renter. Nothing outside the module can create, change or end an agreement.
    function userOf(uint256 id) external view returns (address);
    function userExpires(uint256 id) external view returns (uint256);
}

/// What the Ownership contract calls on the Rights module.
interface IRights {
    function init(uint256 id, address[4] calldata holders, bool attached) external;
    /// The token's holder changed. True if a right attached to the token changed hands (C was written).
    function onHolderChanged(uint256 id) external returns (bool moved);
    /// Raise C's version once. Only the token, only as part of a commit that wrote C.
    function bump(uint256 id) external;
    function anyEffective(uint256 id) external view returns (bool);
    function hasOpen(uint256 id) external view returns (bool);
    function version(uint256 id) external view returns (uint64);
}

/// Builds the token's live description. Kept outside Ownership for size.
interface IMetadata { function uri(uint256 id) external view returns (string memory); }

/// The Offers contract, read by Ownership to lock share moves and sales while an offer is open.
interface IOffers { function isOpen(uint256 id) external view returns (bool); }
/// The payment gate Ownership asks before a whole-token sale or a transfer completes.
interface ISaleGate { function consumeSale(uint256 tokenId, bytes32 ref) external; }
