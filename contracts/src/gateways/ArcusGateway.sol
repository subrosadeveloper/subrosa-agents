// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IVenueGateway} from "../libraries/AgentTypes.sol";
import {AdapterLib} from "../adapters/AdapterLib.sol";
import {IArcusBridgeVault, IVaultFactory, IVaultOwner} from "../adapters/interfaces/IVenues.sol";

/// @notice Deposits WETH or a Stock Token from an AgentVault into the vault owner's own Arcus subaccount.
///         account = bytes32(bytes20(owner)) | bytes32(uint256(index) << 88), index 0-9; the low 11 bytes are zero.
///         The decoded owner must be the calling vault's owner: Arcus withdrawals go only to that wallet.
/// @dev    USDG is always refused (D22: no on-chain USDG deposit on mainnet; `depositConfig(USDG)` is false).
///         The documented `initiateDeposit` reverts NotOwner unless msg.sender is the owner, so this gateway uses
///         the BridgeVault's on-behalf entry (selector 0x277f8fe0, args owner, index, token, amount, bool) which
///         records cancelRecipient = owner: an expired or rejected deposit can be reclaimed only by the owner and the
///         refund goes to the owner, never to this gateway (fork-verified 2026-11-11, chain-facts.md). The trailing
///         flag is passed as false, the value the documented entry records. Whether Arcus credits deposits made
///         through this entry is not yet proven by a real deposit: an owner item before listing.
contract ArcusGateway is IVenueGateway {
    bytes4 internal constant DEPOSIT_FOR_OWNER = 0x277f8fe0;
    uint8 internal constant MAX_INDEX = 9;

    IArcusBridgeVault public immutable bridge;
    address public immutable usdg;
    /// @notice Only vaults this factory opened may deposit; the owner is read from the factory, not from the caller.
    IVaultFactory public immutable factory;

    error UsdgNotOnChain();
    error TokenNotAllowed();
    error BelowMinimum();
    error BadAccount();
    error OwnerMismatch();
    error NotVault();
    error DepositFailed(bytes reason);
    error Leftover();

    event Rescued(address indexed token, uint256 amount);

    constructor(IArcusBridgeVault b, address usdg_, IVaultFactory f) {
        bridge = b;
        usdg = usdg_;
        factory = f;
    }

    function deposit(address token, uint256 amount, bytes32 account) external {
        if (token == usdg) revert UsdgNotOnChain();
        (address owner, uint8 index) = decodeAccount(account);
        address vaultOwner = factory.ownerOf(msg.sender);
        if (vaultOwner == address(0)) revert NotVault();
        if (owner != vaultOwner) revert OwnerMismatch();
        (bool allowed, uint256 minAmount) = bridge.depositConfig(token);
        if (!allowed) revert TokenNotAllowed();
        if (amount == 0 || amount < minAmount) revert BelowMinimum();

        // Per-call delta, not the absolute balance: a stranger's donation must never block funding.
        uint256 pre = AdapterLib.balance(token);
        AdapterLib.pull(token, amount);
        AdapterLib.approve(token, address(bridge), amount);
        (bool ok, bytes memory ret) = address(bridge).call(
            abi.encodeWithSelector(DEPOSIT_FOR_OWNER, owner, uint16(index), token, amount, false)
        );
        if (!ok) revert DepositFailed(ret);
        AdapterLib.approve(token, address(bridge), 0);
        if (AdapterLib.balance(token) != pre) revert Leftover();
    }

    function encodeAccount(address owner, uint8 index) external pure returns (bytes32) {
        if (owner == address(0) || index > MAX_INDEX) revert BadAccount();
        return bytes32(bytes20(owner)) | bytes32(uint256(index) << 88);
    }

    function decodeAccount(bytes32 account) public pure returns (address owner, uint8 index) {
        if (uint256(account) & ((uint256(1) << 88) - 1) != 0) revert BadAccount();
        owner = address(bytes20(account));
        index = uint8(uint256(account) >> 88);
        if (owner == address(0) || index > MAX_INDEX) revert BadAccount();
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
