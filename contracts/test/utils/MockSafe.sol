// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Test stand-in for a Safe proxy (scripts/deploy/test only): slot 0 holds the singleton address like a real SafeProxy,
/// and it answers getThreshold() and getOwners(). Never deployed outside a local anvil.
contract MockSafe {
    address internal singleton;
    address[] internal owners;
    uint256 internal threshold;

    constructor(address singleton_, address[] memory owners_, uint256 threshold_) {
        singleton = singleton_;
        owners = owners_;
        threshold = threshold_;
    }

    function getThreshold() external view returns (uint256) { return threshold; }
    function getOwners() external view returns (address[] memory) { return owners; }
}
