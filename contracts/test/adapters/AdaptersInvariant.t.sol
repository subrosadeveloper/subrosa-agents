// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {TestBase} from "../utils/TestBase.sol";
import {MockERC20} from "../../src/mocks/MockERC20.sol";
import {IAgentAdapter} from "../../src/libraries/AgentTypes.sol";
import {UniswapV4Adapter} from "../../src/adapters/UniswapV4Adapter.sol";
import {UniswapV3Adapter} from "../../src/adapters/UniswapV3Adapter.sol";
import {ZeroExAdapter} from "../../src/adapters/ZeroExAdapter.sol";
import {LifiAdapter} from "../../src/adapters/LifiAdapter.sol";
import {IPoolManager, PoolKey} from "../../src/adapters/interfaces/IUniswapV4.sol";
import {ISwapRouter02} from "../../src/adapters/interfaces/ISwapRouter02.sol";
import {
    Moded,
    MockPoolManager,
    MockRouter02,
    MockSettler,
    MockAllowanceHolder,
    MockDiamond,
    LifiSwapData
} from "./utils/AdapterMocks.sol";

/// @notice Plays the vault (it is its own owner) against every swap adapter with random amounts, directions
///         and venue behaviour (honest, partial fill, stolen output, revert).
contract AdapterHandler {
    MockERC20 public immutable a;
    MockERC20 public immutable b;
    address[4] public targets;
    address[4] public venues; // the spender each target approves
    uint256 public calls;
    uint256 public reverts;

    constructor(MockERC20 a_, MockERC20 b_, address[4] memory t, address[4] memory v) {
        (a, b, targets, venues) = (a_, b_, t, v);
    }

    function owner() external view returns (address) {
        return address(this);
    }

    function _pair(bool dir) internal view returns (address tin, address tout) {
        (tin, tout) = dir ? (address(a), address(b)) : (address(b), address(a));
    }

    function swap(uint256 which, uint256 amt, uint8 mode, bool dir) external {
        which = which % 4;
        amt = 1 + (amt % 1e24);
        (address tin, address tout) = _pair(dir);
        Moded(which == 2 ? settlerAddr : venues[which]).setMode(Moded.Mode(mode % 4));
        if (which == 2) Moded(venues[2]).setMode(Moded.Mode(mode % 2 == 0 ? 0 : 1)); // AH: honest or partial pull
        bytes memory data = _data(which, tin, tout, amt);
        MockERC20(tin).mint(address(this), amt);
        MockERC20(tin).approve(targets[which], amt);
        calls++;
        try IAgentAdapter(targets[which]).swap(tin, tout, amt, 0, address(this), data) {} catch { reverts++; }
        MockERC20(tin).approve(targets[which], 0);
    }

    address public settlerAddr;

    function setSettler(address s) external {
        settlerAddr = s;
    }

    function _data(uint256 which, address tin, address tout, uint256 amt) internal view returns (bytes memory) {
        if (which == 0) {
            (address c0, address c1) = tin < tout ? (tin, tout) : (tout, tin);
            return abi.encode(PoolKey(c0, c1, 3000, 60, address(0)));
        }
        if (which == 1) return abi.encode(uint24(500));
        if (which == 2) {
            return abi.encodeWithSelector(
                bytes4(0x2213bc0b), settlerAddr, tin, amt, settlerAddr, abi.encodeCall(MockSettler.fill, (tin, tout, targets[2]))
            );
        }
        return abi.encodeCall(
            MockDiamond.swapTokensSingleV3ERC20ToERC20,
            (bytes32(0), "", "", address(this), 0, LifiSwapData(venues[3], venues[3], tin, tout, amt, "", false))
        );
    }
}

contract AdaptersInvariantTest is TestBase {
    MockERC20 internal a;
    MockERC20 internal b;
    AdapterHandler internal handler;
    address[4] internal targets;
    address[4] internal spenders;

    function setUp() public {
        a = new MockERC20("USD", "USD", 6);
        b = new MockERC20("STK", "STK", 18);
        MockPoolManager pm = new MockPoolManager();
        MockRouter02 router = new MockRouter02();
        MockAllowanceHolder ah = new MockAllowanceHolder();
        MockSettler settler = new MockSettler();
        MockDiamond diamond = new MockDiamond();

        bytes4[] memory sels = new bytes4[](2);
        sels[0] = 0x4666fc80;
        sels[1] = 0x5fd9ae2e;
        targets = [
            address(new UniswapV4Adapter(IPoolManager(address(pm)))),
            address(new UniswapV3Adapter(ISwapRouter02(address(router)))),
            address(new ZeroExAdapter(address(ah))),
            address(new LifiAdapter(address(diamond), sels))
        ];
        spenders = [address(pm), address(router), address(ah), address(diamond)];
        address[4] memory payers = [address(pm), address(router), address(settler), address(diamond)];
        for (uint256 i; i < 4; i++) {
            a.mint(payers[i], 1e30);
            b.mint(payers[i], 1e30);
            Moded(payers[i]).setRate(address(a), address(b), 25e26);
            Moded(payers[i]).setRate(address(b), address(a), 400e6);
        }
        settler.sync(address(a));
        settler.sync(address(b));
        handler = new AdapterHandler(a, b, targets, spenders);
        handler.setSettler(address(settler));
    }

    function targetContracts() public view returns (address[] memory t) {
        t = new address[](1);
        t[0] = address(handler);
    }

    /// R1: no adapter ever keeps a token or an allowance after a call, whatever the venue did.
    function invariant_adapters_hold_nothing() public view {
        for (uint256 i; i < 4; i++) {
            assertEq(a.balanceOf(targets[i]), 0, "target holds token a");
            assertEq(b.balanceOf(targets[i]), 0, "target holds token b");
            assertEq(a.allowance(targets[i], spenders[i]), 0, "allowance a left");
            assertEq(b.allowance(targets[i], spenders[i]), 0, "allowance b left");
            assertEq(a.allowance(address(handler), targets[i]), 0, "caller allowance a left");
            assertEq(b.allowance(address(handler), targets[i]), 0, "caller allowance b left");
        }
    }

    /// The handler's honest paths really swap (so the invariant is not vacuous).
    function test_handler_honest_paths_succeed() public {
        for (uint256 w; w < 4; w++) {
            handler.swap(w, 1_000e6, 0, true);
            handler.swap(w, 1e18, 0, false);
        }
        assertEq(handler.reverts(), 0, "an honest path reverted");
        assertEq(handler.calls(), 8, "calls");
        invariant_adapters_hold_nothing();
    }
}
