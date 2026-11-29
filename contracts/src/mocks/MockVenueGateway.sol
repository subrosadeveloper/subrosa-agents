// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {MockERC20} from "./MockERC20.sol";

/// @notice Venue deposit double: credits `account` with what it pulled. `greedy` pulls one unit more than asked.
contract MockVenueGateway {
    mapping(bytes32 => mapping(address => uint256)) public credited;
    bool public greedy;

    function setGreedy(bool g) external {
        greedy = g;
    }

    function deposit(address token, uint256 amount, bytes32 account) external {
        MockERC20(token).transferFrom(msg.sender, address(this), greedy ? amount + 1 : amount);
        credited[account][token] += amount;
    }
}
