// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IVenueGateway} from "../libraries/AgentTypes.sol";
import {AdapterLib} from "../adapters/AdapterLib.sol";
import {ILighter, IVaultFactory, IVaultOwner} from "../adapters/interfaces/IVenues.sol";

/// @notice Deposits USDG from an AgentVault into the vault owner's Lighter (Robinhood Chain) account.
///         account = bytes32(bytes20(lighterL1Owner)), low 12 bytes zero; that owner must be the calling vault's
///         owner, and Lighter's secure withdrawal goes only to the account's own L1 address.
/// @dev    USDG only, asset index 3 (`tokenToAssetIndex(USDG)` = 3 on 4663), route 0 (on-chain), minimum 1 USDG.
contract LighterGateway is IVenueGateway {
    uint16 internal constant USDG_ASSET_INDEX = 3;
    /// @dev Lighter's deposit takes a route type; 0 is the value its own on-chain deposits use (fork-verified by
    ///      GatewaysFork). The name here is descriptive, not Lighter's enum member name.
    uint8 internal constant ROUTE_ONCHAIN = 0;
    uint256 internal constant MIN_DEPOSIT = 1e6; // 1 USDG, 6 decimals

    ILighter public immutable lighter;
    address public immutable usdg;
    /// @notice Only vaults this factory opened may deposit; the owner is read from the factory, not from the caller.
    IVaultFactory public immutable factory;

    error UsdgOnly();
    error BelowMinimum();
    error BadAccount();
    error OwnerMismatch();
    error NotVault();
    error Leftover();

    event Rescued(address indexed token, uint256 amount);

    constructor(ILighter l, address usdg_, IVaultFactory f) {
        lighter = l;
        usdg = usdg_;
        factory = f;
    }

    function deposit(address token, uint256 amount, bytes32 account) external {
        if (token != usdg) revert UsdgOnly();
        if (amount < MIN_DEPOSIT) revert BelowMinimum();
        if (uint256(account) & type(uint96).max != 0) revert BadAccount();
        address owner = address(bytes20(account));
        if (owner == address(0)) revert BadAccount();
        address vaultOwner = factory.ownerOf(msg.sender);
        if (vaultOwner == address(0)) revert NotVault();
        if (owner != vaultOwner) revert OwnerMismatch();

        // Per-call delta, not the absolute balance: a stranger's donation must never block funding.
        uint256 pre = AdapterLib.balance(token);
        AdapterLib.pull(token, amount);
        AdapterLib.approve(token, address(lighter), amount);
        lighter.deposit(owner, USDG_ASSET_INDEX, ROUTE_ONCHAIN, amount);
        AdapterLib.approve(token, address(lighter), 0);
        if (AdapterLib.balance(token) != pre) revert Leftover();
    }

    /// @notice Tokens that reached this gateway outside a deposit (a donation, a mistaken transfer) would sit here
    ///         for good: a deposit only ever moves what it pulled. Anyone may send such a balance to the registry
    ///         owner (the brand Safe). There is no admin and no choice of destination, and a deposit in flight
    ///         cannot be touched: it reverts unless the gateway ends with exactly the balance it started with.
    function rescue(address token) external returns (uint256 amount) {
        amount = AdapterLib.sweep(token, IVaultOwner(factory.registry()).owner());
        emit Rescued(token, amount);
    }
}
