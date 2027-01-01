// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// TEST ONLY. A stand-in for a layer 2 stable token (for example USDC on Polygon). Anyone can mint any amount, up to
/// a per-call limit, so testers can pay each other. It has no value. Never list it on a real deployment.
contract MockStable is ERC20 {
    constructor() ERC20("ARCOS Test USD", "tUSD") {}
    function decimals() public pure override returns (uint8) { return 6; }
    function mint(address to, uint256 amount) external {
        require(amount <= 1_000_000 * 1e6, "limit 1,000,000 per call");
        _mint(to, amount);
    }
}
