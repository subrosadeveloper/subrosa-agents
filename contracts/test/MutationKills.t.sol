// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {TestBase} from "./utils/TestBase.sol";
import {AdapterSetup} from "./adapters/AdapterSetup.sol";
import {AgentRegistry} from "../src/AgentRegistry.sol";
import {AgentVault} from "../src/AgentVault.sol";
import {ReceiptBoard} from "../src/ReceiptBoard.sol";
import {SubscriptionRouter} from "../src/SubscriptionRouter.sol";
import {LighterGateway} from "../src/gateways/LighterGateway.sol";
import {UniswapV4Adapter} from "../src/adapters/UniswapV4Adapter.sol";
import {AdapterLib} from "../src/adapters/AdapterLib.sol";
import {ILighter, IVaultFactory} from "../src/adapters/interfaces/IVenues.sol";
import {SelfFactory} from "./utils/SelfFactory.sol";
import {IERC20} from "../src/interfaces/IERC20.sol";
import {Asset} from "../src/libraries/AgentTypes.sol";
import {MockUSDG} from "../src/mocks/MockUSDG.sol";
import {PoolKey, SwapParams, IPoolManager, IUnlockCallback} from "../src/adapters/interfaces/IUniswapV4.sol";

/// @notice Lighter double that takes only half of what it is told to deposit (leaves the rest on the gateway).
contract HalfLighter {
    address internal immutable token;

    constructor(address t) {
        token = t;
    }

    function deposit(address, uint16, uint8, uint256 amount) external payable {
        MockUSDG(token).transferFrom(msg.sender, address(this), amount / 2);
    }
}

/// @notice ERC-20 whose approve answers false without reverting (some tokens do this).
contract FalseApproveToken {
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
    address internal token = address(0x70CE);

    function setUp() public {
        vm.warp(1_794_236_400);
        reg = new AgentRegistry(safe, 1 days);
    }

    function _ok() internal view returns (Asset memory) {
        return Asset(true, false, false, false, 18, 1 hours, 0, feed);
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
        vm.expectRevert(AgentRegistry.BadAsset.selector);
        reg.queueAsset(token, a);
        a.decimals = 36;
        reg.queueAsset(token, a); // 36 is allowed
        vm.stopPrank();
    }

    // queueAsset line 2: a priced asset needs a feed AND a staleness bound (either missing is refused)
    function test_queue_asset_needs_feed_and_max_stale() public {
        vm.startPrank(safe);
        Asset memory a = _ok();
        a.feed = address(0);
        vm.expectRevert(AgentRegistry.BadAsset.selector);
        reg.queueAsset(token, a);
        a = _ok();
        a.maxStale = 0;
        vm.expectRevert(AgentRegistry.BadAsset.selector);
        reg.queueAsset(token, a);
        a = _ok();
        a.fixedUsd = true;
        a.feed = address(0);
        a.maxStale = 0;
        reg.queueAsset(token, a); // a fixed-USD asset needs neither
        vm.stopPrank();
    }

    function test_queue_adapter_and_venue_reject_zero() public {
        vm.startPrank(safe);
        vm.expectRevert(AgentRegistry.BadAsset.selector);
        reg.queueAdapter(address(0));
        vm.expectRevert(AgentRegistry.BadAsset.selector);
        reg.queueVenue(address(0));
        vm.stopPrank();
    }

    // Without the NotQueued guards anyone could apply a never-queued asset, adapter, venue or delay at once.
    function test_apply_never_queued_reverts() public {
        vm.expectRevert(AgentRegistry.NotQueued.selector);
        reg.applyAsset(token);
        vm.expectRevert(AgentRegistry.NotQueued.selector);
        reg.applyAdapter(address(0xADA));
        vm.expectRevert(AgentRegistry.NotQueued.selector);
        reg.applyVenue(address(0x7E9));
        vm.expectRevert(AgentRegistry.NotQueued.selector);
        reg.applyDelay();
        assertFalse(reg.isAdapter(address(0xADA)), "adapter listed without a queue");
        assertFalse(reg.isVenue(address(0x7E9)), "venue listed without a queue");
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

    // SubscriptionRouter constructor: `if (address(usdg_) == address(0)) revert ZeroPayee()`
    function test_router_refuses_zero_usdg() public {
        vm.expectRevert(SubscriptionRouter.ZeroPayee.selector);
        new SubscriptionRouter(address(0x5AFE), IERC20(address(0)), address(1), address(2), address(3), address(4));
    }
}

/// @notice The gateway is called by a vault; this test stands in for one (owner() == this).
contract GatewayKillsTest is TestBase {
    function owner() external view returns (address) {
        return address(this);
    }

    // LighterGateway: `if (AdapterLib.balance(token) != pre) revert Leftover()`
    function test_lighter_leftover_reverts() public {
        MockUSDG usdg = new MockUSDG();
        HalfLighter half = new HalfLighter(address(usdg));
        LighterGateway gw = new LighterGateway(ILighter(address(half)), address(usdg), IVaultFactory(address(new SelfFactory())));
        usdg.mint(address(this), 10e6);
        usdg.approve(address(gw), 10e6);
        vm.expectRevert(LighterGateway.Leftover.selector);
        gw.deposit(address(usdg), 10e6, bytes32(bytes20(address(this))));
    }

    // LighterGateway: `if (owner == address(0)) revert BadAccount()`
    function test_lighter_zero_owner_is_bad_account() public {
        MockUSDG usdg = new MockUSDG();
        LighterGateway gw = new LighterGateway(ILighter(address(new HalfLighter(address(usdg)))), address(usdg), IVaultFactory(address(new SelfFactory())));
        vm.expectRevert(LighterGateway.BadAccount.selector);
        gw.deposit(address(usdg), 10e6, bytes32(0));
    }

    // AdapterLib.approve: a token answering false (ok == true, ret == false) must revert
    function test_approve_returning_false_reverts() public {
        FalseApproveToken t = new FalseApproveToken();
        HalfLighter half = new HalfLighter(address(t));
        LighterGateway gw = new LighterGateway(ILighter(address(half)), address(t), IVaultFactory(address(new SelfFactory())));
        t.mint(address(this), 10e6);
        t.approve(address(gw), 10e6);
        vm.expectRevert(AdapterLib.ApproveFailed.selector);
        gw.deposit(address(t), 10e6, bytes32(bytes20(address(this))));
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
        vault.swap(address(adapter), address(usdg), address(nvda), 0, "");
    }

    // UniswapV4Adapter.swap: `if (amountIn > uint256(type(int256).max)) revert BadDelta()`
    function test_v4_amount_over_int256_is_bad_delta() public {
        vm.expectRevert(UniswapV4Adapter.BadDelta.selector);
        v4.swap(
            address(usdg),
            address(tsla),
            uint256(type(int256).max) + 1,
            0,
            address(this),
            _v4Data(address(usdg), address(tsla))
        );
    }

    // UniswapV4Adapter.unlockCallback: `if (out < minOut) revert BelowMinOut()`
    function test_v4_below_min_out() public {
        usdg.mint(address(this), 100e6);
        usdg.approve(address(v4), 100e6);
        vm.expectRevert(UniswapV4Adapter.BelowMinOut.selector);
        v4.swap(
            address(usdg), address(tsla), 100e6, type(uint128).max, address(this), _v4Data(address(usdg), address(tsla))
        );
    }

    // AgentVault.fundVenue: `if (amount == 0) revert ZeroAmount()`
    function test_fund_venue_zero_amount_is_zero_amount() public {
        vm.prank(owner);
        vault.setVenueAccount(address(venue), ACCT);
        vm.prank(agent);
        vm.expectRevert(AgentVault.ZeroAmount.selector);
        vault.fundVenue(address(venue), address(usdg), 0);
    }

    // AgentVault._approve: a listed token whose approve answers false stops the swap before any call
    function test_vault_approve_returning_false_reverts() public {
        FalseApproveToken t = new FalseApproveToken();
        vm.prank(safe);
        registry.queueAsset(address(t), Asset(true, true, false, false, 6, 0, 0, address(0)));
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
        usdg.mint(address(this), 100e6);
        usdg.approve(address(bad), 100e6);
        vm.expectRevert(UniswapV4Adapter.BadDelta.selector);
        bad.swap(address(usdg), address(tsla), 100e6, 0, address(this), _v4Data(address(usdg), address(tsla)));
    }
}
