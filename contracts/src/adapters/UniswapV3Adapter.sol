// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IAgentAdapter} from "../libraries/AgentTypes.sol";
import {AdapterLib} from "./AdapterLib.sol";
import {ISwapRouter02} from "./interfaces/ISwapRouter02.sol";

/// @notice Exact-input single-pool swap through Uniswap v3 SwapRouter02 `exactInputSingle`. The recipient is always
///         `to` and the minimum is always the vault's `minOut`; `data` carries only the fee tier.
/// @dev    data = abi.encode(uint24 fee), fee in {100, 500, 3000, 10000}. No owner, no storage, no receive().
contract UniswapV3Adapter is IAgentAdapter {
    ISwapRouter02 public immutable router;

    error FeeNotAllowed();

    constructor(ISwapRouter02 r) {
        router = r;
    }

    function swap(address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut, address to, bytes calldata data)
        external
        returns (uint256 amountOut)
    {
        if (data.length != 32) revert FeeNotAllowed();
        uint256 fee = abi.decode(data, (uint256));
        if (fee != 100 && fee != 500 && fee != 3000 && fee != 10_000) revert FeeNotAllowed();

        AdapterLib.pull(tokenIn, amountIn);
        AdapterLib.approve(tokenIn, address(router), amountIn);
        amountOut = router.exactInputSingle(
            ISwapRouter02.ExactInputSingleParams(tokenIn, tokenOut, uint24(fee), to, amountIn, minOut, 0)
        );
        AdapterLib.approve(tokenIn, address(router), 0);
        AdapterLib.sweep(tokenIn, msg.sender);
    }
}
