// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Arcus BridgeVault (Robinhood Chain 4663, EIP-1967 proxy 0x14b1...897c). Selectors matched against the
///         implementation bytecode and behaviour read on a fork (docs/research/chain-facts.md, 2026-11-11).
interface IArcusBridgeVault {
    /// @return allowed whether the token is accepted, minAmount in the token's smallest unit
    function depositConfig(address token) external view returns (bool allowed, uint256 minAmount);
    function depositExpiryPeriod() external view returns (uint64);
    function depositsPaused() external view returns (bool);
    /// @notice Documented entry: reverts NotOwner unless msg.sender == owner, so a contract cannot use it for a user.
    function initiateDeposit(address owner, uint16 accountIndex, address token, uint256 amount) external;
    /// @notice Only the deposit's cancelRecipient may call it, and only after expiry; the tokens go to it.
    function cancelDeposit(uint64 inboxIndex) external;
}

/// @notice Lighter on Robinhood Chain (proxy 0x94bA...fF9d). `deposit` selector 0x8a857083 is in the implementation.
interface ILighter {
    function deposit(address to, uint16 assetIndex, uint8 routeType, uint256 amount) external payable;
    function tokenToAssetIndex(address token) external view returns (uint16);
}

/// @notice The vault factory's record: the owner of a vault it opened, zero for anything else.
interface IVaultFactory {
    function ownerOf(address vault) external view returns (address);
    function registry() external view returns (address);
}

interface IVaultOwner {
    function owner() external view returns (address);
}
