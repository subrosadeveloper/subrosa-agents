// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {TestBase} from "./utils/TestBase.sol";
import {vmx} from "./utils/VmExt.sol";
import {SubscriptionRouter} from "../src/SubscriptionRouter.sol";
import {IERC20} from "../src/interfaces/IERC20.sol";
import {MockUSDC} from "../src/mocks/MockUSDC.sol";
import {AgentRegistry} from "../src/AgentRegistry.sol";

/// @notice A queued plan or payee change dies at eta + GRACE, exactly like the registry's queue: it can be applied
///         from its eta until eta + GRACE and must be queued again after that. Written without the new GRACE() and
///         Expired names so it compiles against the router before the window (88ddfdf) and fails there.
contract RouterGraceTest is TestBase {
    uint64 internal constant GRACE = 14 days; // the registry's window, checked against both contracts below
    bytes4 internal constant EXPIRED = bytes4(keccak256("Expired()"));
    address internal safe = address(0x5AFE);
    SubscriptionRouter internal router;

    function setUp() public {
        vmx.warp(1_794_236_400);
        MockUSDC usdc = new MockUSDC();
        router = new SubscriptionRouter(safe, IERC20(address(usdc)), address(1), address(2), address(3), address(4));
    }

    function _queuePlan(uint96 price) internal returns (uint64 eta) {
        vmx.prank(safe);
        router.queuePlan(5, SubscriptionRouter.Plan(price, 30 days, true));
        (, eta) = router.pendingPlan(5);
    }

    function _queuePayees(address ops_) internal returns (uint64 eta) {
        vmx.prank(safe);
        router.queuePayees(ops_, address(0xBB), address(0xCC), address(0xDD));
        (,,,, eta) = router.pendingPayees();
    }

    function test_grace_matches_the_registry() public {
        (bool ok, bytes memory ret) = address(router).staticcall(abi.encodeWithSignature("GRACE()"));
        assertTrue(ok && ret.length == 32, "router has no GRACE()");
        assertEq(abi.decode(ret, (uint256)), uint256(GRACE), "router GRACE");
        AgentRegistry reg = new AgentRegistry(safe, 2 days);
        assertEq(uint256(reg.GRACE()), uint256(GRACE), "registry GRACE");
    }

    function test_apply_plan_after_grace_reverts() public {
        uint64 eta = _queuePlan(19e6);
        vmx.warp(uint256(eta) + GRACE + 1);
        vmx.expectRevert(EXPIRED);
        router.applyPlan(5);
        (, uint32 period, bool active) = router.plans(5);
        assertFalse(active, "an expired plan went live");
        assertEq(period, 0, "an expired plan changed the period");
    }

    function test_apply_plan_at_the_last_second_of_grace_works() public {
        uint64 eta = _queuePlan(19e6);
        vmx.warp(uint256(eta) + GRACE);
        router.applyPlan(5);
        (uint96 price,, bool active) = router.plans(5);
        assertTrue(active, "live at eta + GRACE");
        assertEq(price, 19e6, "price");
    }

    function test_expired_plan_can_be_requeued() public {
        uint64 eta = _queuePlan(19e6);
        vmx.warp(uint256(eta) + GRACE + 1);
        vmx.expectRevert(EXPIRED);
        router.applyPlan(5);
        uint64 eta2 = _queuePlan(29e6);
        assertEq(uint256(eta2), block.timestamp + router.DELAY(), "a fresh delay");
        vmx.expectRevert(SubscriptionRouter.TooEarly.selector);
        router.applyPlan(5);
        vmx.warp(eta2);
        router.applyPlan(5);
        (uint96 price,, bool active) = router.plans(5);
        assertTrue(active && price == 29e6, "the re-queued plan applied");
    }

    function test_apply_payees_after_grace_reverts() public {
        uint64 eta = _queuePayees(address(0xAA));
        vmx.warp(uint256(eta) + GRACE + 1);
        vmx.expectRevert(EXPIRED);
        router.applyPayees();
        assertEq(router.ops(), address(1), "expired payees applied");
        assertEq(router.treasury(), address(2), "expired treasury applied");
    }

    function test_apply_payees_at_the_last_second_of_grace_works() public {
        uint64 eta = _queuePayees(address(0xAA));
        vmx.warp(uint256(eta) + GRACE);
        router.applyPayees();
        assertEq(router.ops(), address(0xAA), "ops at eta + GRACE");
        assertEq(router.burn(), address(0xDD), "burn at eta + GRACE");
    }

    function test_expired_payees_can_be_requeued() public {
        uint64 eta = _queuePayees(address(0xAA));
        vmx.warp(uint256(eta) + GRACE + 1);
        vmx.expectRevert(EXPIRED);
        router.applyPayees();
        uint64 eta2 = _queuePayees(address(0xAB));
        vmx.expectRevert(SubscriptionRouter.TooEarly.selector);
        router.applyPayees();
        vmx.warp(eta2);
        router.applyPayees();
        assertEq(router.ops(), address(0xAB), "the re-queued payees applied");
    }
}
