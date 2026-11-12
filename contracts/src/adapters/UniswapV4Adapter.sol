// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IAgentAdapter} from "../libraries/AgentTypes.sol";
import {SafeTransferLib} from "../libraries/SafeTransferLib.sol";
import {AdapterLib} from "./AdapterLib.sol";
import {IPoolManager, IUnlockCallback, PoolKey, SwapParams} from "./interfaces/IUniswapV4.sol";

/// @notice Exact-input, single-pool swap straight against the Uniswap v4 PoolManager (unlock -> swap -> settle ->
///         take). Only plain pools: no hooks, no dynamic fee, one of the four standard (fee, tickSpacing) pairs, no
///         native ETH. No owner, no storage, no receive(); whatever is not swapped goes back to the caller.
/// @dev    data = abi.encode(PoolKey). The vault sets `minOut` from its oracle and re-measures both balances.
contract UniswapV4Adapter is IAgentAdapter, IUnlockCallback {
    using SafeTransferLib for address;

    uint160 internal constant MIN_SQRT_PRICE_PLUS_ONE = 4295128740;
    uint160 internal constant MAX_SQRT_PRICE_MINUS_ONE = 1461446703485210103287273052203988822378723970341;
    uint24 internal constant DYNAMIC_FEE_FLAG = 0x800000;

    IPoolManager public immutable poolManager;

    error PoolNotAllowed();
    error TokenMismatch();
    error NotPoolManager();
    error BelowMinOut();
    error BadDelta();

    constructor(IPoolManager pm) {
        poolManager = pm;
    }

    function swap(address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut, address to, bytes calldata data)
        external
        returns (uint256 amountOut)
    {
        PoolKey memory key = abi.decode(data, (PoolKey));
        if (!poolAllowed(key)) revert PoolNotAllowed();
        bool zeroForOne = tokenIn == key.currency0;
        if (zeroForOne ? tokenOut != key.currency1 : (tokenIn != key.currency1 || tokenOut != key.currency0)) {
            revert TokenMismatch();
        }
        if (amountIn > uint256(type(int256).max)) revert BadDelta();

        AdapterLib.pull(tokenIn, amountIn);
        (, amountOut) = abi.decode(
            poolManager.unlock(abi.encode(key, zeroForOne, amountIn, minOut, to)), (uint256, uint256)
        );
        AdapterLib.sweep(tokenIn, msg.sender); // partial fill at the price limit: the rest goes back
    }

    function unlockCallback(bytes calldata raw) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        (PoolKey memory key, bool zeroForOne, uint256 amountIn, uint256 minOut, address to) =
            abi.decode(raw, (PoolKey, bool, uint256, uint256, address));

        int256 delta = poolManager.swap(
            key,
            SwapParams(
                zeroForOne, -int256(amountIn), zeroForOne ? MIN_SQRT_PRICE_PLUS_ONE : MAX_SQRT_PRICE_MINUS_ONE
            ),
            ""
        );
        int128 d0 = int128(delta >> 128);
        int128 d1 = int128(delta);
        (int128 dIn, int128 dOut) = zeroForOne ? (d0, d1) : (d1, d0);
        if (dIn > 0 || dOut < 0) revert BadDelta();
        uint256 paid = uint256(uint128(-dIn));
        uint256 out = uint256(uint128(dOut));
        if (paid > amountIn) revert BadDelta();
        if (out < minOut) revert BelowMinOut();

        (address tin, address tout) = zeroForOne ? (key.currency0, key.currency1) : (key.currency1, key.currency0);
        if (paid != 0) {
            poolManager.sync(tin);
            tin.safeTransfer(address(poolManager), paid);
            poolManager.settle();
        }
        if (out != 0) poolManager.take(tout, to, out);
        return abi.encode(paid, out);
    }

    /// @notice Plain pools only: hooks == 0, static fee, standard (fee, tickSpacing), both currencies ERC-20.
    function poolAllowed(PoolKey memory key) public pure returns (bool) {
        if (key.hooks != address(0) || key.currency0 == address(0) || key.currency1 == address(0)) return false;
        if (key.currency0 >= key.currency1) return false;
        if (key.fee & DYNAMIC_FEE_FLAG != 0) return false;
        return (key.fee == 100 && key.tickSpacing == 1) || (key.fee == 500 && key.tickSpacing == 10)
            || (key.fee == 3000 && key.tickSpacing == 60) || (key.fee == 10_000 && key.tickSpacing == 200);
    }
}
