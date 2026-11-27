// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice A price source the registry may name for one asset. It returns the USD price of one whole token with
///         18 decimals, and it must revert (never return a made-up value) when its price is stale, not positive or
///         otherwise unusable. The registry still refuses a zero answer.
interface IPriceSource {
    function priceUsd18(address token) external view returns (uint256);
}
