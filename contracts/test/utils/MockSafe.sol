// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Test stand-in for a Safe proxy (app/scripts/deploy/test only): slot 0 holds the singleton address like a real SafeProxy,
/// and it answers getThreshold(), getOwners() and getModulesPaginated(). addModule lists a module (the state a
/// module-enabling Safe setup leaves) so the deploy checks can be shown to refuse it. Never deployed outside a local anvil.
contract MockSafe {
    address internal singleton;
    address[] internal owners;
    uint256 internal threshold;
    address[] internal modules;

    constructor(address singleton_, address[] memory owners_, uint256 threshold_) {
        singleton = singleton_;
        owners = owners_;
        threshold = threshold_;
    }

    function getThreshold() external view returns (uint256) { return threshold; }
    function getOwners() external view returns (address[] memory) { return owners; }
    function addModule(address m) external { modules.push(m); }

    function getModulesPaginated(address, uint256) external view returns (address[] memory page, address next) {
        return (modules, address(0x1));
    }
}
