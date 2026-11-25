// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {MockERC20} from "./MockERC20.sol";

/// @notice Stock Token double: 18-decimal ERC-20 + ERC-8056 multiplier fields.
/// @dev    Time-aware like the real Robinhood Stock Tokens: once `effectiveAt` has passed, `uiMultiplier()` returns
///         the new value, so `uiMultiplier() == newUIMultiplier()` after the change while `effectiveAt` stays set.
contract MockStock is MockERC20 {
    uint256 internal _uiMultiplier = 1e18;
    uint256 public newUIMultiplier = 1e18;
    uint256 public effectiveAt;

    constructor(string memory s) MockERC20(s, s, 18) {}

    function uiMultiplier() external view returns (uint256) {
        if (effectiveAt != 0 && block.timestamp >= effectiveAt) return newUIMultiplier;
        return _uiMultiplier;
    }

    function setMultiplier(uint256 m) external {
        _uiMultiplier = m;
        newUIMultiplier = m;
        effectiveAt = 0;
    }

    function schedule(uint256 m, uint256 at) external {
        if (effectiveAt != 0 && block.timestamp >= effectiveAt) _uiMultiplier = newUIMultiplier; // roll a past change
        newUIMultiplier = m;
        effectiveAt = at;
    }
}
