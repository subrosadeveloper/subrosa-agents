// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IVenueGateway} from "../libraries/AgentTypes.sol";
import {SafeTransferLib} from "../libraries/SafeTransferLib.sol";

/// @title  DepositWalletGateway
/// @notice Venue gateway for deposit-wallet linkage (B:277): moves exactly `amount` of `token` from the caller (the
///         vault) straight to the deposit wallet named by `account`, the account the vault owner set. It credits
///         `account` only: no other destination exists in this contract, it holds nothing, has no owner and no
///         settings. `account` is a 20-byte address left-padded to 32 bytes; anything else is refused.
contract DepositWalletGateway is IVenueGateway {
    using SafeTransferLib for address;

    error BadAccount();
    error ZeroAmount();

    event Deposited(address indexed from, address indexed token, address indexed wallet, uint256 amount);

    function deposit(address token, uint256 amount, bytes32 account) external {
        if (amount == 0) revert ZeroAmount();
        if (uint256(account) >> 160 != 0 || account == bytes32(0)) revert BadAccount();
        address wallet = address(uint160(uint256(account)));
        token.safeTransferFrom(msg.sender, wallet, amount);
        emit Deposited(msg.sender, token, wallet, amount);
    }
}
