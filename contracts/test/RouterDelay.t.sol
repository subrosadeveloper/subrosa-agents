// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {TestBase} from "./utils/TestBase.sol";
import {vmx} from "./utils/VmExt.sol";
import {SubscriptionRouter} from "../src/SubscriptionRouter.sol";
import {IERC20} from "../src/interfaces/IERC20.sol";
import {MockUSDG} from "../src/mocks/MockUSDG.sol";
import {AgentRegistry} from "../src/AgentRegistry.sol";

/// @notice Path 19 regression: the router owner cannot change a plan or the payees in the same block. Written with
///         low-level calls so it compiles against the old router (instant setPlan / setPayees) and fails there.
contract RouterNoInstantChangeTest is TestBase {
    address internal safe = address(0x5AFE);
    SubscriptionRouter internal router;

    function setUp() public {
        MockUSDG usdg = new MockUSDG();
        router = new SubscriptionRouter(safe, IERC20(address(usdg)), address(1), address(2), address(3), address(4));
    }

    function test_owner_cannot_set_a_plan_instantly() public {
        vmx.prank(safe);
        (bool ok,) = address(router)
            .call(
                abi.encodeWithSignature(
                    "setPlan(uint8,(uint96,uint32,bool))", uint8(5), uint96(19e6), uint32(30 days), true
                )
            );
        ok; // either gone or a no-op: what matters is that nothing changed
        (uint96 price,, bool active) = router.plans(5);
        assertTrue(!active, "a plan went live in the same block");
        assertEq(price, 0, "price changed in the same block");
    }

    function test_owner_cannot_set_payees_instantly() public {
        vmx.prank(safe);
        (bool ok,) = address(router)
            .call(
                abi.encodeWithSignature(
                    "setPayees(address,address,address,address)",
                    address(0xAA),
                    address(0xBB),
                    address(0xCC),
                    address(0xDD)
                )
            );
        ok;
        assertEq(router.ops(), address(1), "ops changed in the same block");
        assertEq(router.treasury(), address(2), "treasury changed in the same block");
    }
}

interface LogVm {
    struct Log {
        bytes32[] topics;
        bytes data;
        address emitter;
    }

    function recordLogs() external;
    function getRecordedLogs() external returns (Log[] memory);
}

/// @notice Path 19: plan and payee changes are bounded, queued for DELAY, applied by anyone, cancellable by the owner
///         with an event; taking a plan off sale stays instant.
contract RouterDelayTest is TestBase {
    LogVm internal constant lvm = LogVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address internal safe = address(0x5AFE);
    SubscriptionRouter internal router;

    function setUp() public {
        vmx.warp(1_794_236_400);
        MockUSDG usdg = new MockUSDG();
        router = new SubscriptionRouter(safe, IERC20(address(usdg)), address(1), address(2), address(3), address(4));
    }

    function _plan(uint8 id) internal view returns (uint96 price, uint32 period, bool active) {
        (price, period, active) = router.plans(id);
    }

    function test_plan_waits_out_the_delay() public {
        vmx.prank(safe);
        router.queuePlan(5, SubscriptionRouter.Plan(19e6, 30 days, true));
        (,, bool active) = _plan(5);
        assertFalse(active, "live before the delay");
        vmx.warp(block.timestamp + router.DELAY() - 1);
        vmx.expectRevert(SubscriptionRouter.TooEarly.selector);
        router.applyPlan(5);
        vmx.warp(block.timestamp + 1);
        router.applyPlan(5); // anyone
        (uint96 price, uint32 period, bool on) = _plan(5);
        assertTrue(on, "live after the delay");
        assertEq(price, 19e6, "price");
        assertEq(period, 30 days, "period");
        vmx.expectRevert(SubscriptionRouter.NotQueued.selector);
        router.applyPlan(5); // applied once
    }

    function test_plan_bounds() public {
        uint96 maxP = router.MAX_PRICE_USD6();
        uint32 minT = router.MIN_PERIOD();
        uint32 maxT = router.MAX_PERIOD();
        vmx.startPrank(safe);
        vmx.expectRevert(SubscriptionRouter.BadPlan.selector);
        router.queuePlan(5, SubscriptionRouter.Plan(maxP + 1, 30 days, true));
        vmx.expectRevert(SubscriptionRouter.BadPlan.selector);
        router.queuePlan(5, SubscriptionRouter.Plan(0, 30 days, true));
        vmx.expectRevert(SubscriptionRouter.BadPlan.selector);
        router.queuePlan(5, SubscriptionRouter.Plan(19e6, minT - 1, true));
        vmx.expectRevert(SubscriptionRouter.BadPlan.selector);
        router.queuePlan(5, SubscriptionRouter.Plan(19e6, maxT + 1, true));
        vmx.expectRevert(SubscriptionRouter.BadPlan.selector);
        router.queuePlan(5, SubscriptionRouter.Plan(19e6, 30 days, false)); // off sale is deactivatePlan
        router.queuePlan(5, SubscriptionRouter.Plan(maxP, minT, true)); // edges are allowed
        router.queuePlan(6, SubscriptionRouter.Plan(1, maxT, true));
        vmx.stopPrank();
    }

    function test_only_owner_queues_and_cancels() public {
        vmx.expectRevert(bytes4(keccak256("NotOwner()")));
        router.queuePlan(5, SubscriptionRouter.Plan(19e6, 30 days, true));
        vmx.expectRevert(bytes4(keccak256("NotOwner()")));
        router.queuePayees(address(9), address(9), address(9), address(9));
        vmx.expectRevert(bytes4(keccak256("NotOwner()")));
        router.cancelQueuedPlan(5);
        vmx.expectRevert(bytes4(keccak256("NotOwner()")));
        router.cancelQueuedPayees();
        vmx.expectRevert(bytes4(keccak256("NotOwner()")));
        router.deactivatePlan(5);
    }

    function test_cancel_plan_emits_and_clears() public {
        vmx.prank(safe);
        vmx.expectRevert(SubscriptionRouter.NotQueued.selector);
        router.cancelQueuedPlan(5);
        vmx.prank(safe);
        router.queuePlan(5, SubscriptionRouter.Plan(19e6, 30 days, true));
        lvm.recordLogs();
        vmx.prank(safe);
        router.cancelQueuedPlan(5);
        LogVm.Log[] memory logs = lvm.getRecordedLogs();
        assertEq(logs.length, 1, "one event");
        assertEq(logs[0].topics[0], keccak256("PlanCancelled(uint8)"), "PlanCancelled");
        assertEq(logs[0].topics[1], bytes32(uint256(5)), "plan id");
        vmx.warp(block.timestamp + router.DELAY());
        vmx.expectRevert(SubscriptionRouter.NotQueued.selector);
        router.applyPlan(5);
    }

    function test_deactivate_is_instant_and_drops_the_queue() public {
        vmx.prank(safe);
        router.queuePlan(5, SubscriptionRouter.Plan(19e6, 30 days, true));
        vmx.warp(block.timestamp + router.DELAY());
        router.applyPlan(5);
        vmx.prank(safe);
        router.queuePlan(5, SubscriptionRouter.Plan(29e6, 30 days, true));
        vmx.prank(safe);
        router.deactivatePlan(5);
        (uint96 price,, bool active) = _plan(5);
        assertFalse(active, "off sale at once");
        assertEq(price, 19e6, "price kept for the record");
        (, uint64 eta) = router.pendingPlan(5);
        assertEq(eta, 0, "queued change dropped");
    }

    function test_payees_wait_out_the_delay() public {
        vmx.prank(safe);
        router.queuePayees(address(0xAA), address(0xBB), address(0xCC), address(0xDD));
        assertEq(router.ops(), address(1), "ops unchanged before the delay");
        vmx.expectRevert(SubscriptionRouter.TooEarly.selector);
        router.applyPayees();
        vmx.warp(block.timestamp + router.DELAY());
        router.applyPayees();
        assertEq(router.ops(), address(0xAA), "ops");
        assertEq(router.treasury(), address(0xBB), "treasury");
        assertEq(router.perks(), address(0xCC), "perks");
        assertEq(router.burn(), address(0xDD), "burn");
        vmx.expectRevert(SubscriptionRouter.NotQueued.selector);
        router.applyPayees();
    }

    function test_cancel_payees_emits_and_clears() public {
        vmx.prank(safe);
        vmx.expectRevert(SubscriptionRouter.NotQueued.selector);
        router.cancelQueuedPayees();
        vmx.prank(safe);
        router.queuePayees(address(0xAA), address(0xBB), address(0xCC), address(0xDD));
        lvm.recordLogs();
        vmx.prank(safe);
        router.cancelQueuedPayees();
        LogVm.Log[] memory logs = lvm.getRecordedLogs();
        assertEq(logs.length, 1, "one event");
        assertEq(logs[0].topics[0], keccak256("PayeesCancelled()"), "PayeesCancelled");
        vmx.warp(block.timestamp + router.DELAY());
        vmx.expectRevert(SubscriptionRouter.NotQueued.selector);
        router.applyPayees();
        assertEq(router.ops(), address(1), "ops unchanged");
    }
}

/// @notice Path 19: cancelling a queued registry delay change is public (an event), and only the owner can do it.
contract RegistryCancelDelayEventTest is TestBase {
    LogVm internal constant lvm = LogVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function test_cancel_queued_delay_emits() public {
        AgentRegistry reg = new AgentRegistry(address(0x5AFE), 2 days);
        vmx.prank(address(0x5AFE));
        reg.queueDelay(3 days);
        vmx.expectRevert(bytes4(keccak256("NotOwner()")));
        reg.cancelQueuedDelay();
        lvm.recordLogs();
        vmx.prank(address(0x5AFE));
        reg.cancelQueuedDelay();
        LogVm.Log[] memory logs = lvm.getRecordedLogs();
        assertEq(logs.length, 1, "one event");
        assertEq(logs[0].topics[0], keccak256("DelayCancelled(uint64)"), "DelayCancelled");
        assertEq(abi.decode(logs[0].data, (uint256)), 3 days, "names the cancelled delay");
        assertEq(reg.pendingDelayEta(), 0, "eta cleared");
        vmx.expectRevert(AgentRegistry.NotQueued.selector);
        reg.applyDelay();
    }
}
