// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Authority Root: the one mechanism every change passes (generic Module infrastructure)
/// @notice A Module inherits this and fills in the hooks. It stores no business state itself.
///
/// The fixed path, with no way around it:
///   1  read the current state and check the request's versions (every domain the action READS)
///   2  pick the rule for the action
///   3  evaluate the approvers' authority on the state BEFORE the change
///   4  evaluate any delegation under its declared policy
///   5  external inputs and stage, preconditions, apply the change, then test the invariants on the result
///   6  commit: every domain the action WROTE rises once, in the same transaction, and History (an event) is appended
/// A revert anywhere undoes the whole change. That revert is the COMMIT GATE (not to be confused with the
/// token's transfer lock, which lives in the token contract).
///
/// THE WRITE RULE: a change may write only the domains it read. `_apply` reports what it wrote, and the root
/// refuses the commit if that is more than what was read. So a request can never be stale in a domain it changed
/// without the request having been checked against that domain.
///
/// Authority has two shapes. Independent: established in its own domain (owners above a threshold).
/// Derived: inherited from a relationship (a delegate, a counterparty). Both are also exposed as a question
/// (`decide`) through the same hooks, so the answer can never differ from what is enforced.
///
/// Versions only catch stale requests. Current state decides; History is only a log.
abstract contract AuthorityRoot {
    enum Shape { Independent, Derived }

    struct Decision {
        bool ok;
        Shape shape;
        uint16 required;   // for threshold rules: the share (bps) that must be exceeded
        uint16 held;       // for threshold rules: what the approvers hold now (bps)
        string why;        // set when the denial is not a plain threshold failure
    }

    /// Domains. Each has its own version. A = ownership, B = agreements, C = rights over the work.
    uint8 internal constant DA = 1;
    uint8 internal constant DB = 2;
    uint8 internal constant DC = 4;

    event Transition(uint256 indexed tokenId, string action, address[] approvers, uint8 written, uint64[3] versions);

    error StaleVersion(uint8 domain, uint64 requested, uint64 current);
    error NotAuthorized(uint16 requiredAbove, uint16 held);
    error NotAllowed(string why);
    error InvariantBroken(string which);

    // ---- hooks a Module must provide -------------------------------------------------
    function _version(uint256 id, uint8 domain) internal view virtual returns (uint64);
    function _versions(uint256 id) internal view virtual returns (uint64[3] memory);
    /// Bitmask of domains whose version the request must match (what the action reads). Evaluated on the current state.
    function _reads(uint256 id, bytes32 action, bytes memory data) internal view virtual returns (uint8);
    function _authority(uint256 id, address[] memory approvers, bytes32 action, bytes memory data) internal view virtual returns (Decision memory);
    /// Step 4. Returns a reason if a delegation under the action does not hold, or "" if it does (or none applies).
    function _delegation(uint256 id, address[] memory approvers, bytes32 action, bytes memory data) internal view virtual returns (string memory);
    function _lifecycle(uint256 id, address[] memory approvers, bytes32 action) internal view virtual;
    function _preconditions(uint256 id, address[] memory approvers, bytes32 action, bytes memory data) internal view virtual;
    /// Applies the change and returns the bitmask of domains it WROTE (0 = wrote nothing).
    function _apply(uint256 id, address[] memory approvers, bytes32 action, bytes memory data) internal virtual returns (uint8 written);
    function _invariants(uint256 id) internal view virtual;
    function _bump(uint256 id, uint8 domain) internal virtual;
    function _actionName(bytes32 action) internal pure virtual returns (string memory);

    // ---- the one path -----------------------------------------------------------------
    function _execute(uint256 id, bytes32 action, bytes memory data, uint64[3] memory expected, address[] memory approvers) internal {
        // 1. read the current state, check the request is current in every domain this action reads
        if (_version(id, 0) == 0) revert NotAllowed("no such token");
        uint8 reads = _reads(id, action, data);
        for (uint8 d = 0; d < 3; d++) {
            if (reads & (uint8(1) << d) != 0) {
                uint64 cur = _version(id, d);
                if (cur != expected[d]) revert StaleVersion(d, expected[d], cur);
            }
        }
        // 2 and 3. rule and authority, judged on the state before any change
        Decision memory dec = _authority(id, approvers, action, data);
        if (!dec.ok) {
            if (bytes(dec.why).length == 0) revert NotAuthorized(dec.required, dec.held);
            revert NotAllowed(dec.why);
        }
        // 4. delegation, if the action uses one
        string memory dw = _delegation(id, approvers, action, data);
        if (bytes(dw).length != 0) revert NotAllowed(dw);
        // 5. external inputs and stage, preconditions, apply, invariants
        _lifecycle(id, approvers, action);
        _preconditions(id, approvers, action, data);
        uint8 written = _apply(id, approvers, action, data);
        if (written & ~reads != 0) revert InvariantBroken("a change wrote a domain it did not read");
        _invariants(id);
        // 6. commit: each domain written rises once
        for (uint8 k = 0; k < 3; k++) if (written & (uint8(1) << k) != 0) _bump(id, k);
        emit Transition(id, _actionName(action), approvers, written, _versions(id));
    }

    /// Computed authority: the same hooks the transitions use, exposed as a question.
    function decide(uint256 id, address who, bytes32 action, bytes calldata data)
        external view returns (bool allowed, Shape shape, string memory reason)
    {
        address[] memory a = new address[](1);
        a[0] = who;
        Decision memory dec = _authority(id, a, action, data);
        if (!dec.ok) return (false, dec.shape, bytes(dec.why).length == 0 ? "below the required threshold" : dec.why);
        string memory dw = _delegation(id, a, action, data);
        if (bytes(dw).length != 0) return (false, dec.shape, dw);
        return (true, dec.shape, "");
    }
}
