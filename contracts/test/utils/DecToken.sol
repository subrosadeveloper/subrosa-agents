// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @dev A token stand-in whose decimals() a test can set, for the registry's listing checks.
contract DecToken {
    uint8 public decimals;

    constructor(uint8 d) {
        decimals = d;
    }

    function setDecimals(uint8 d) external {
        decimals = d;
    }
}
