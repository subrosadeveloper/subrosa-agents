// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IVaultOwner} from "../../src/adapters/interfaces/IVenues.sol";

/// @dev Stands in for the vault factory where a test contract itself plays the vault: owner = the caller's owner().
contract SelfFactory {
    function ownerOf(address v) external view returns (address) {
        return IVaultOwner(v).owner();
    }
}
