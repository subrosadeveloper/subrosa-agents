// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {MockERC20} from "./MockERC20.sol";

interface IVaultLike {
    function swap(address, address, address, uint256, bytes calldata) external returns (uint256);
    function withdraw(address, address, uint256) external;
}

/// @notice Swap adapter double with a fixed rate per pair and misbehaviour modes for tests.
contract MockSwapAdapter {
    enum Mode {
        Honest,
        Underpay, //  pays half
        PullLess, //  pulls half the input, pays full rate on the half
        Reenter, //   calls back into the vault's swap
        Steal //      tries to call the vault's withdraw
    }

    Mode public mode;
    mapping(address => mapping(address => uint256)) public rate1e18; // out per in, raw units

    function setRate(address tin, address tout, uint256 r) external {
        rate1e18[tin][tout] = r;
    }

    function setMode(Mode m) external {
        mode = m;
    }

    function swap(address tin, address tout, uint256 amountIn, uint256, address to, bytes calldata)
        external
        returns (uint256 out)
    {
        if (mode == Mode.Reenter) IVaultLike(msg.sender).swap(address(this), tin, tout, amountIn, "");
        if (mode == Mode.Steal) IVaultLike(msg.sender).withdraw(tin, address(this), amountIn);
        uint256 pull = mode == Mode.PullLess ? amountIn / 2 : amountIn;
        MockERC20(tin).transferFrom(msg.sender, address(this), pull);
        out = (pull * rate1e18[tin][tout]) / 1e18;
        if (mode == Mode.Underpay) out /= 2;
        MockERC20(tout).transfer(to, out);
    }
}
