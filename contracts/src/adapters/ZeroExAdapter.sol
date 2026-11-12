// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IAgentAdapter} from "../libraries/AgentTypes.sol";
import {AdapterLib} from "./AdapterLib.sol";

/// @notice Runs a 0x quote through the canonical AllowanceHolder. `data` is the quote's calldata for
///         `AllowanceHolder.exec(operator, token, amount, target, data)`; the call target is always the immutable
///         AllowanceHolder, never an address from the quote. Checked before any transfer: the selector is `exec`,
///         token == tokenIn, 0 < amount <= amountIn, operator == target, and the target is not a token or the caller.
/// @dev    Output the quote sends here is forwarded to `to`; unspent input goes back to the caller. The vault
///         re-measures and enforces its own oracle floor. No owner, no storage, no receive().
contract ZeroExAdapter is IAgentAdapter {
    bytes4 internal constant EXEC = 0x2213bc0b; // exec(address,address,uint256,address,bytes)

    address public immutable allowanceHolder;

    error WrongSelector();
    error TokenMismatch();
    error OverPull();
    error BadTarget();
    error CallFailed(bytes reason);

    constructor(address ah) {
        allowanceHolder = ah;
    }

    function swap(address tokenIn, address tokenOut, uint256 amountIn, uint256, address to, bytes calldata data)
        external
        returns (uint256 amountOut)
    {
        if (data.length < 4 + 5 * 32 || bytes4(data[:4]) != EXEC) revert WrongSelector();
        (address operator, address token, uint256 amount, address target,) =
            abi.decode(data[4:], (address, address, uint256, address, bytes));
        if (token != tokenIn) revert TokenMismatch();
        if (amount == 0 || amount > amountIn) revert OverPull();
        if (
            operator != target || target == address(0) || target == tokenIn || target == tokenOut
                || target == msg.sender || target == address(this) || target == allowanceHolder
        ) revert BadTarget();

        AdapterLib.pull(tokenIn, amount);
        AdapterLib.approve(tokenIn, allowanceHolder, amount);
        (bool ok, bytes memory ret) = allowanceHolder.call(data);
        if (!ok) revert CallFailed(ret);
        AdapterLib.approve(tokenIn, allowanceHolder, 0);
        amountOut = AdapterLib.sweep(tokenOut, to);
        AdapterLib.sweep(tokenIn, msg.sender);
    }
}
