// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {MockERC20} from "./MockERC20.sol";

/// @notice Stock Token double: 18-decimal ERC-20 + ERC-8056 multiplier fields.
contract MockStock is MockERC20 {
    uint256 public uiMultiplier = 1e18;
    uint256 public newUIMultiplier = 1e18;
    uint256 public effectiveAt;

    constructor(string memory s) MockERC20(s, s, 18) {}

    function setMultiplier(uint256 m) external {
        uiMultiplier = m;
        newUIMultiplier = m;
        effectiveAt = 0;
    }

    function schedule(uint256 m, uint256 at) external {
        newUIMultiplier = m;
        effectiveAt = at;
    }
}
