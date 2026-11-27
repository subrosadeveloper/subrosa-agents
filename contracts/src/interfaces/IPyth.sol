// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice The part of the Pyth pull-oracle contract a price source reads (Pyth's `PythStructs.Price` layout).
interface IPyth {
    struct Price {
        int64 price;
        uint64 conf;
        int32 expo;
        uint256 publishTime;
    }

    /// @notice The latest stored price for `id`, with no freshness check by Pyth itself (the caller checks).
    function getPriceUnsafe(bytes32 id) external view returns (Price memory);
}
