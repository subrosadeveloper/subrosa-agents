// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IAgentAdapter} from "../libraries/AgentTypes.sol";
import {AdapterLib} from "./AdapterLib.sol";

/// @notice Runs a LI.FI same-chain swap quote against the LI.FI Diamond. Only the selectors fixed at deploy may be
///         called (same-chain ERC-20 to ERC-20 swaps, e.g. GenericSwapFacetV3 0x4666fc80 / 0x5fd9ae2e); every bridge
///         selector reverts. The quote's receiver (4th head word of the GenericSwapFacetV3 calls) must be `to`.
/// @dev    Accepted risk, bounded and stated: the quote's inner steps are not parsed, so a route may pay part of the
///         output elsewhere (fees, positive slippage) or leave an intermediate token behind. What the vault gets is
///         still re-measured by the vault against its oracle floor, so a compromised agent key can lose at most the
///         owner's maxSlippageBps of a trade this way, inside the per-trade and per-day caps, and never the
///         principal. "Holds nothing" is enforced here for tokenIn and tokenOut only.
///         The selector set lives in one immutable word (up to 8 selectors), so it can never change after deploy.
///         The Diamond is approved for exactly `amountIn` of `tokenIn` and reset to 0; leftovers are returned.
contract LifiAdapter is IAgentAdapter {
    address public immutable diamond;
    uint256 internal immutable packedSelectors; // selector i in bits [32*i, 32*i+32), 0 = empty slot
    uint256 internal immutable selectorCount;

    error SelectorNotAllowed();
    error BadSelectorSet();
    error ReceiverNotTo();
    error CallFailed(bytes reason);

    constructor(address d, bytes4[] memory allowedSelectors) {
        uint256 n = allowedSelectors.length;
        if (n == 0 || n > 8) revert BadSelectorSet();
        uint256 packed;
        for (uint256 i; i < n; i++) {
            if (allowedSelectors[i] == bytes4(0)) revert BadSelectorSet();
            packed |= uint256(uint32(allowedSelectors[i])) << (32 * i);
        }
        diamond = d;
        packedSelectors = packed;
        selectorCount = n;
    }

    function selectorAllowed(bytes4 s) public view returns (bool) {
        if (s == bytes4(0)) return false;
        for (uint256 i; i < selectorCount; i++) {
            if (uint32(packedSelectors >> (32 * i)) == uint32(s)) return true;
        }
        return false;
    }

    function swap(address tokenIn, address tokenOut, uint256 amountIn, uint256, address to, bytes calldata data)
        external
        returns (uint256 amountOut)
    {
        if (data.length < 4 + 5 * 32 || !selectorAllowed(bytes4(data[:4]))) revert SelectorNotAllowed();
        // (bytes32 transactionId, string integrator, string referrer, address receiver, uint256 minAmountOut, ...)
        address receiver = address(uint160(uint256(bytes32(data[4 + 3 * 32:4 + 4 * 32]))));
        if (receiver != to) revert ReceiverNotTo();

        AdapterLib.pull(tokenIn, amountIn);
        AdapterLib.approve(tokenIn, diamond, amountIn);
        (bool ok, bytes memory ret) = diamond.call(data);
        if (!ok) revert CallFailed(ret);
        AdapterLib.approve(tokenIn, diamond, 0);
        amountOut = AdapterLib.sweep(tokenOut, to);
        AdapterLib.sweep(tokenIn, msg.sender);
    }
}
