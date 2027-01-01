// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// Test stablecoin. 6 decimals, anyone can mint. TEST ONLY.
contract MockERC20 is ERC20 {
    constructor() ERC20("Mock USD", "mUSD") {}
    function decimals() public pure override returns (uint8) { return 6; }
    function mint(address to, uint256 n) external { _mint(to, n); }
}

/// A token that keeps 1% of every transfer. The settlement contract must refuse it.
contract FeeToken is ERC20 {
    constructor() ERC20("Fee Token", "FEE") {}
    function mint(address to, uint256 n) external { _mint(to, n); }
    function _update(address from, address to, uint256 v) internal override {
        if (from != address(0) && to != address(0)) { uint256 fee = v / 100; super._update(from, address(0), fee); v -= fee; }
        super._update(from, to, v);
    }
}

interface ISettle { function pay(uint256 id) external payable; }

/// A token that calls back into pay() while it is being transferred. The settlement contract must refuse the re-entry.
contract ReentrantToken is ERC20 {
    address public target; uint256 public rid;
    constructor() ERC20("Reentrant", "RE") {}
    function mint(address to, uint256 n) external { _mint(to, n); }
    function arm(address t, uint256 r) external { target = t; rid = r; }
    function _update(address from, address to, uint256 v) internal override {
        super._update(from, to, v);
        if (target != address(0) && from != address(0) && to == target) { address t = target; target = address(0); ISettle(t).pay(rid); }
    }
}
