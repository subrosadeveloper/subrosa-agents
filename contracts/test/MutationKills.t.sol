// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {TestBase} from "./utils/TestBase.sol";
import {AdapterSetup} from "./adapters/AdapterSetup.sol";
import {AgentRegistry} from "../src/AgentRegistry.sol";
import {AgentVault} from "../src/AgentVault.sol";
import {ReceiptBoard} from "../src/ReceiptBoard.sol";
import {SubscriptionRouter} from "../src/SubscriptionRouter.sol";
import {UniswapV3Adapter} from "../src/adapters/UniswapV3Adapter.sol";
import {ISwapRouter02} from "../src/adapters/interfaces/ISwapRouter02.sol";
import {UniswapV4Adapter} from "../src/adapters/UniswapV4Adapter.sol";
import {AdapterLib} from "../src/adapters/AdapterLib.sol";
import {IERC20} from "../src/interfaces/IERC20.sol";
import {Asset} from "../src/libraries/AgentTypes.sol";
import {MockUSDC} from "../src/mocks/MockUSDC.sol";
import {DecToken} from "./utils/DecToken.sol";
import {PoolKey, SwapParams, IPoolManager, IUnlockCallback} from "../src/adapters/interfaces/IUniswapV4.sol";

/// @notice ERC-20 whose approve answers false without reverting (some tokens do this).
contract FalseApproveToken {
    uint8 public constant decimals = 6;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
    }

    function approve(address s, uint256 a) external returns (bool) {
        allowance[msg.sender][s] = a;
        return msg.sender == address(0); // always false for a real caller
    }

    function transferFrom(address f, address t, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a;
        balanceOf[f] -= a;
        balanceOf[t] += a;
        return true;
    }
}

/// @notice PoolManager double that answers every swap with a negative output delta (the caller would owe the pool output).
contract BadDeltaPoolManager {
    function unlock(bytes calldata data) external returns (bytes memory) {
        return IUnlockCallback(msg.sender).unlockCallback(data);
    }

    function swap(PoolKey memory, SwapParams memory, bytes calldata) external pure returns (int256) {
        return (int256(-1) << 128) | (int256(-1) & int256(uint256(type(uint128).max))); // both deltas -1: output owed
    }
}

/// @notice Path 9: one named test per mutation survivor of the audit run (seed 7). Each fails on its mutant.
contract RegistryGuardKillsTest is TestBase {
    address internal safe = address(0x5AFE);
    AgentRegistry internal reg;
    address internal feed = address(0xFEED);
    DecToken internal dt;
    address internal token;

    function setUp() public {
        vm.warp(1_794_236_400);
        reg = new AgentRegistry(safe, 1 days);
        dt = new DecToken(18);
        token = address(dt);
    }

    function _ok() internal view returns (Asset memory) {
        return Asset(true, false, 18, feed);
    }

    // AgentRegistry constructor: `if (delay_ < MIN_DELAY || delay_ > MAX_DELAY) revert BadDelay()`
    function test_constructor_delay_bounds() public {
        vm.expectRevert(AgentRegistry.BadDelay.selector);
        new AgentRegistry(safe, 1 days - 1);
        vm.expectRevert(AgentRegistry.BadDelay.selector);
        new AgentRegistry(safe, 30 days + 1);
        assertEq(new AgentRegistry(safe, 1 days).delay(), 1 days, "min edge");
        assertEq(new AgentRegistry(safe, 30 days).delay(), 30 days, "max edge");
    }

    // queueAsset line 1: token zero, unlisted, decimals over 36, each on its own
    function test_queue_asset_rejects_each_bad_field() public {
        vm.startPrank(safe);
        vm.expectRevert(AgentRegistry.BadAsset.selector);
        reg.queueAsset(address(0), _ok());
        Asset memory a = _ok();
        a.listed = false;
        vm.expectRevert(AgentRegistry.BadAsset.selector);
        reg.queueAsset(token, a);
        a = _ok();
        a.decimals = 37;
        dt.setDecimals(37);
        vm.expectRevert(AgentRegistry.BadAsset.selector);
        reg.queueAsset(token, a);
        a.decimals = 36;
        dt.setDecimals(36);
        reg.queueAsset(token, a); // 36 is allowed
        vm.stopPrank();
    }

    // queueAsset line 2: exactly one way to price (a priced asset names a source, a fixed-USD asset names none)
    function test_queue_asset_needs_exactly_one_pricing() public {
        vm.startPrank(safe);
        Asset memory a = _ok();
        a.source = address(0);
        vm.expectRevert(AgentRegistry.BadAsset.selector);
        reg.queueAsset(token, a);
        a = _ok();
        a.fixedUsd = true;
        vm.expectRevert(AgentRegistry.BadAsset.selector);
        reg.queueAsset(token, a); // fixed USD with a source is contradictory
        a.source = address(0);
        reg.queueAsset(token, a); // a fixed-USD asset needs no source (18 here: the check is the token's own)
        vm.stopPrank();
    }

    function test_queue_adapter_rejects_zero() public {
        vm.startPrank(safe);
        vm.expectRevert(AgentRegistry.BadAsset.selector);
        reg.queueAdapter(address(0));
        vm.stopPrank();
    }

    // Without the NotQueued guards anyone could apply a never-queued asset, adapter or delay at once.
    function test_apply_never_queued_reverts() public {
        vm.expectRevert(AgentRegistry.NotQueued.selector);
        reg.applyAsset(token);
        vm.expectRevert(AgentRegistry.NotQueued.selector);
        reg.applyAdapter(address(0xADA));
        vm.expectRevert(AgentRegistry.NotQueued.selector);
        reg.applyDelay();
        assertFalse(reg.isAdapter(address(0xADA)), "adapter listed without a queue");
    }
}

contract BoardAndRouterKillsTest is TestBase {
    // ReceiptBoard.applyRotation: `if (r.eta == 0) revert NotQueued()`
    function test_board_apply_never_queued_rotation_reverts() public {
        ReceiptBoard rb = new ReceiptBoard();
        bytes32 id = rb.openBook(keccak256("s"), address(0x9E9), keccak256("att"), 2 days);
        vm.expectRevert(ReceiptBoard.NotQueued.selector);
        rb.applyRotation(id);
        (, address reporter,,,) = rb.books(id);
        assertEq(reporter, address(0x9E9), "reporter unchanged");
    }

    // ReceiptBoard.openBook: `if (rotationDelay < MIN_ROTATION_DELAY) revert BadDelay()`
    function test_board_rotation_delay_floor() public {
        ReceiptBoard rb = new ReceiptBoard();
        uint64 minD = rb.MIN_ROTATION_DELAY();
        vm.expectRevert(ReceiptBoard.BadDelay.selector);
        rb.openBook(keccak256("s"), address(0x9E9), keccak256("att"), minD - 1);
        rb.openBook(keccak256("s"), address(0x9E9), keccak256("att"), minD);
    }

    // SubscriptionRouter constructor: `if (address(usdc_) == address(0)) revert ZeroPayee()`
    function test_router_refuses_zero_usdc() public {
        vm.expectRevert(SubscriptionRouter.ZeroPayee.selector);
        new SubscriptionRouter(address(0x5AFE), IERC20(address(0)), address(1), address(2), address(3), address(4));
    }
}

contract ApproveKillsTest is TestBase {
    // AdapterLib.approve: a token answering false (ok == true, ret == false) must revert
    function test_approve_returning_false_reverts() public {
        FalseApproveToken t = new FalseApproveToken();
        UniswapV3Adapter ad = new UniswapV3Adapter(ISwapRouter02(address(0x2071)));
        t.mint(address(this), 10e6);
        t.approve(address(ad), 10e6);
        vm.expectRevert(AdapterLib.ApproveFailed.selector);
        ad.swap(address(t), address(0x70CE), 10e6, 0, address(this), abi.encode(uint256(500)));
    }
}

contract VaultAndV4KillsTest is AdapterSetup {
    // AgentVault.agentLive: `policy.agent != address(0) && block.timestamp <= policy.agentUntil`
    function test_agent_live_tracks_key_and_expiry() public {
        assertTrue(vault.agentLive(), "live agent reads live");
        (, uint64 until,,,) = vault.policy();
        vm.warp(until);
        assertTrue(vault.agentLive(), "live up to and including agentUntil");
        vm.warp(uint256(until) + 1);
        assertFalse(vault.agentLive(), "expired");
        vm.warp(until);
        vm.prank(owner);
        vault.revoke();
        assertFalse(vault.agentLive(), "revoked");
    }

    // AgentVault.swap: `if (amountIn == 0) revert ZeroAmount()`
    function test_swap_zero_amount_is_zero_amount() public {
        vm.prank(agent);
        vm.expectRevert(AgentVault.ZeroAmount.selector);
        vault.swap(address(adapter), address(usdc), address(nvda), 0, "");
    }

    // UniswapV4Adapter.swap: `if (amountIn > uint256(type(int256).max)) revert BadDelta()`
    function test_v4_amount_over_int256_is_bad_delta() public {
        vm.expectRevert(UniswapV4Adapter.BadDelta.selector);
        v4.swap(
            address(usdc),
            address(tsla),
            uint256(type(int256).max) + 1,
            0,
            address(this),
            _v4Data(address(usdc), address(tsla))
        );
    }

    // UniswapV4Adapter.unlockCallback: `if (out < minOut) revert BelowMinOut()`
    function test_v4_below_min_out() public {
        usdc.mint(address(this), 100e6);
        usdc.approve(address(v4), 100e6);
        vm.expectRevert(UniswapV4Adapter.BelowMinOut.selector);
        v4.swap(
            address(usdc), address(tsla), 100e6, type(uint128).max, address(this), _v4Data(address(usdc), address(tsla))
        );
    }

    // AgentVault._approve: a listed token whose approve answers false stops the swap before any call
    function test_vault_approve_returning_false_reverts() public {
        FalseApproveToken t = new FalseApproveToken();
        vm.prank(safe);
        registry.queueAsset(address(t), Asset(true, true, 6, address(0)));
        vm.warp(block.timestamp + 1 days);
        registry.applyAsset(address(t));
        nvdaFeed.pushNow(200e8);
        t.mint(address(vault), 100e6);
        vm.prank(agent);
        vm.expectRevert(AgentVault.ApproveFailed.selector);
        vault.swap(address(adapter), address(t), address(nvda), 100e6, "");
    }

    // UniswapV4Adapter.unlockCallback: `if (dIn > 0 || dOut < 0) revert BadDelta()`
    function test_v4_negative_output_delta_is_bad_delta() public {
        UniswapV4Adapter bad = new UniswapV4Adapter(IPoolManager(address(new BadDeltaPoolManager())));
        usdc.mint(address(this), 100e6);
        usdc.approve(address(bad), 100e6);
        vm.expectRevert(UniswapV4Adapter.BadDelta.selector);
        bad.swap(address(usdc), address(tsla), 100e6, 0, address(this), _v4Data(address(usdc), address(tsla)));
    }
}
