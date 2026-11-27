// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IPriceSource} from "../interfaces/IPriceSource.sol";

/// @notice Test double for IPriceSource: one price for one token, 8 decimals, with an update time and a staleness
///         bound, so the registry's and vault's price paths can be exercised without a real oracle.
contract MockPriceSource is IPriceSource {
    string public description;
    uint32 public immutable maxStale;
    int256 public answer;
    uint256 public updatedAt;

    error Stale();
    error BadPrice();

    constructor(string memory desc, uint32 maxStale_) {
        description = desc;
        maxStale = maxStale_;
    }

    function push(int256 answer8, uint256 at) public {
        answer = answer8;
        updatedAt = at;
    }

    function pushNow(int256 answer8) external {
        push(answer8, block.timestamp);
    }

    function priceUsd18(address) external view returns (uint256) {
        if (answer <= 0) revert BadPrice();
        if (updatedAt > block.timestamp || block.timestamp - updatedAt > maxStale) revert Stale();
        return uint256(answer) * 1e10;
    }
}
