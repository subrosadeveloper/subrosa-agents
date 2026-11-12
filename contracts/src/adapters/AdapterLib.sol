// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {SafeTransferLib} from "../libraries/SafeTransferLib.sol";

interface IBalance {
    function balanceOf(address) external view returns (uint256);
}

/// @notice Shared helpers for the stateless adapters and gateways: exact approvals that always end at zero and a
///         sweep that leaves the contract holding nothing (input back to the caller, output to `to`).
library AdapterLib {
    using SafeTransferLib for address;

    error ApproveFailed();

    function pull(address token, uint256 amount) internal {
        token.safeTransferFrom(msg.sender, address(this), amount);
    }

    function approve(address token, address spender, uint256 amount) internal {
        (bool ok, bytes memory ret) = token.call(abi.encodeWithSelector(0x095ea7b3, spender, amount));
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert ApproveFailed();
    }

    function balance(address token) internal view returns (uint256) {
        return IBalance(token).balanceOf(address(this));
    }

    /// @dev Sends this contract's whole balance of `token` to `to`; returns the amount sent.
    function sweep(address token, address to) internal returns (uint256 amt) {
        amt = balance(token);
        if (amt != 0) token.safeTransfer(to, amt);
    }
}
