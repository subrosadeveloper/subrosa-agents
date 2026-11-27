// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {TestBase} from "./utils/TestBase.sol";
import {vmx} from "./utils/VmExt.sol";
import {SubscriptionRouter} from "../src/SubscriptionRouter.sol";
import {AgentVault} from "../src/AgentVault.sol";
import {AgentVaultFactory} from "../src/AgentVaultFactory.sol";
import {IERC20} from "../src/interfaces/IERC20.sol";
import {Owned2Step} from "../src/utils/Owned2Step.sol";
import {MockUSDC} from "../src/mocks/MockUSDC.sol";
import {SafeTransferLib} from "../src/libraries/SafeTransferLib.sol";

abstract contract RouterBase is TestBase {
    address internal safe = address(0x5AFE);
    address internal ops = address(0x0905);
    address internal treasury = address(0x7EA5);
    address internal perks = address(0x9E85);
    address internal burnTo = address(0xB024);
    uint8 internal constant SOLO = 1;
    uint8 internal constant PLUS = 2;

    SubscriptionRouter internal router;

    function _deploy(IERC20 token) internal {
        router = new SubscriptionRouter(safe, token, ops, treasury, perks, burnTo);
        vmx.startPrank(safe);
        router.queuePlan(SOLO, SubscriptionRouter.Plan(19e6, 30 days, true));
        router.queuePlan(PLUS, SubscriptionRouter.Plan(49e6, 30 days, true));
        vmx.stopPrank();
        vmx.warp(block.timestamp + router.DELAY());
        router.applyPlan(SOLO);
        router.applyPlan(PLUS);
    }

    /// @dev queue, wait out the delay, apply (plan changes are never instant)
    function _setPlan(uint8 id, SubscriptionRouter.Plan memory p) internal {
        vmx.prank(router.owner());
        router.queuePlan(id, p);
        vmx.warp(block.timestamp + router.DELAY());
        router.applyPlan(id);
    }
}

/// @notice Random payers pay random plans; ghost totals let the invariants check that the router
///         ends every call with nothing and every unit paid reached a payee.
contract RouterHandler {
    SubscriptionRouter public router;
    MockUSDC public usdc;
    uint256 public paidTotal;

    constructor(SubscriptionRouter r, MockUSDC u) {
        (router, usdc) = (r, u);
    }

    function pay(uint256 who, bytes32 tag, uint8 planId, uint8 periods) external {
        address payer = address(uint160(0x1000 + (who % 16)));
        planId = 1 + (planId % 2);
        periods = 1 + (periods % 12);
        (uint96 price,,) = router.plans(planId);
        uint256 amount = uint256(price) * periods;
        usdc.mint(payer, amount);
        vmx.startPrank(payer);
        usdc.approve(address(router), amount);
        router.pay(tag, planId, periods, type(uint256).max);
        vmx.stopPrank();
        paidTotal += amount;
    }

    function warp(uint32 secs) external {
        vmx.warp(block.timestamp + (secs % 90 days));
    }

    function reprice(uint8 planId, uint96 price) external {
        uint8 id = 1 + (planId % 2);
        vmx.prank(router.owner());
        router.queuePlan(id, SubscriptionRouter.Plan(uint96(1 + (price % 1_000e6)), 30 days, true));
        vmx.warp(block.timestamp + router.DELAY());
        router.applyPlan(id);
    }
}

contract SubscriptionRouterTest is RouterBase {
    MockUSDC internal usdc;
    RouterHandler internal handler;
    uint256 internal payerPk = 0xBA7E5;
    address internal payer;
    bytes32 internal constant TAG = keccak256("account-commitment");

    function setUp() public {
        vmx.warp(1_794_236_400);
        usdc = new MockUSDC();
        _deploy(IERC20(address(usdc)));
        payer = vmx.addr(payerPk);
        usdc.mint(payer, 10_000e6);
        vmx.prank(payer);
        usdc.approve(address(router), type(uint256).max);
        handler = new RouterHandler(router, usdc);
    }

    function targetContracts() public view returns (address[] memory t) {
        t = new address[](1);
        t[0] = address(handler);
    }

    function _payees() internal view returns (uint256) {
        return usdc.balanceOf(ops) + usdc.balanceOf(treasury) + usdc.balanceOf(perks) + usdc.balanceOf(burnTo);
    }

    // R1
    function testFuzz_split_exact(uint96 price, uint8 periods) public {
        price = uint96(bound(price, 1, router.MAX_PRICE_USD6()));
        periods = uint8(bound(periods, 1, 12));
        _setPlan(7, SubscriptionRouter.Plan(price, 30 days, true));
        uint256 amount = uint256(price) * periods;
        usdc.mint(payer, amount);
        vmx.prank(payer);
        router.pay(TAG, 7, periods, type(uint256).max);

        uint256 t = amount * 10 / 100;
        uint256 p = amount * 5 / 100;
        uint256 b = amount * 5 / 100;
        assertEq(usdc.balanceOf(treasury), t, "treasury 10%");
        assertEq(usdc.balanceOf(perks), p, "perks 5%");
        assertEq(usdc.balanceOf(burnTo), b, "burn 5%");
        assertEq(usdc.balanceOf(ops), amount - (t + p + b), "ops remainder");
        assertEq(_payees(), amount, "sum == amount");
        assertEq(usdc.balanceOf(address(router)), 0, "router empty");
    }

    // R2
    function test_extends_from_now_when_lapsed() public {
        vmx.prank(payer);
        router.pay(TAG, SOLO, 1, type(uint256).max);
        assertEq(router.paidUntil(TAG), block.timestamp + 30 days, "first payment from now");
        vmx.warp(block.timestamp + 45 days); // lapsed 15 days ago
        vmx.prank(payer);
        router.pay(TAG, SOLO, 2, type(uint256).max);
        assertEq(router.paidUntil(TAG), block.timestamp + 60 days, "lapsed: extends from now, not the old date");
    }

    function test_stacks_when_active() public {
        vmx.prank(payer);
        router.pay(TAG, PLUS, 1, type(uint256).max);
        uint64 first = router.paidUntil(TAG);
        vmx.warp(block.timestamp + 10 days);
        vmx.prank(payer);
        router.pay(TAG, PLUS, 3, type(uint256).max);
        assertEq(router.paidUntil(TAG), first + 90 days, "active: stacks on paidUntil");
    }

    // R3
    function test_bad_plan_or_periods() public {
        vmx.prank(payer);
        vmx.expectRevert(SubscriptionRouter.BadPlan.selector);
        router.pay(TAG, 9, 1, type(uint256).max); // never set
        vmx.prank(safe);
        router.deactivatePlan(SOLO);
        vmx.prank(payer);
        vmx.expectRevert(SubscriptionRouter.BadPlan.selector);
        router.pay(TAG, SOLO, 1, type(uint256).max); // deactivated
        vmx.prank(payer);
        vmx.expectRevert(SubscriptionRouter.BadPeriods.selector);
        router.pay(TAG, PLUS, 0, type(uint256).max);
        vmx.prank(payer);
        vmx.expectRevert(SubscriptionRouter.BadPeriods.selector);
        router.pay(TAG, PLUS, 13, type(uint256).max);
        vmx.prank(payer);
        router.pay(TAG, PLUS, 12, type(uint256).max); // 12 is the limit
        vmx.prank(safe);
        vmx.expectRevert(SubscriptionRouter.BadPlan.selector);
        router.queuePlan(3, SubscriptionRouter.Plan(0, 30 days, true)); // active plans need a price and a period
    }

    // R4
    function invariant_router_holds_nothing() public view {
        assertEq(usdc.balanceOf(address(router)), 0, "router holds USDC");
        assertEq(_payees(), handler.paidTotal(), "every unit paid reached a payee");
    }

    // R5
    function test_payees() public {
        vmx.startPrank(safe);
        vmx.expectRevert(SubscriptionRouter.ZeroPayee.selector);
        router.queuePayees(address(0), treasury, perks, burnTo);
        vmx.expectRevert(SubscriptionRouter.ZeroPayee.selector);
        router.queuePayees(ops, address(0), perks, burnTo);
        vmx.expectRevert(SubscriptionRouter.ZeroPayee.selector);
        router.queuePayees(ops, treasury, address(0), burnTo);
        vmx.expectRevert(SubscriptionRouter.ZeroPayee.selector);
        router.queuePayees(ops, treasury, perks, address(0));
        vmx.stopPrank();
        vmx.expectRevert(Owned2Step.NotOwner.selector);
        router.queuePayees(ops, ops, ops, ops); // not the owner

        // A payer with an open allowance: the owner (or anyone) calling pay spends its own funds, never the payer's.
        uint256 before = usdc.balanceOf(payer);
        vmx.prank(safe);
        vmx.expectRevert(SafeTransferLib.TransferFromFailed.selector);
        router.pay(TAG, SOLO, 1, type(uint256).max);
        assertEq(usdc.balanceOf(payer), before, "payer untouched");

        // A past payment cannot be changed: repricing, retiming or new payees leave paidUntil and payouts as they were.
        vmx.prank(payer);
        router.pay(TAG, SOLO, 1, type(uint256).max);
        uint64 until = router.paidUntil(TAG);
        uint256 opsGot = usdc.balanceOf(ops);
        vmx.startPrank(safe);
        router.queuePlan(SOLO, SubscriptionRouter.Plan(1_000e6, 1 days, true));
        router.queuePayees(address(0xAA), address(0xBB), address(0xCC), address(0xDD));
        vmx.stopPrank();
        vmx.warp(block.timestamp + router.DELAY());
        router.applyPlan(SOLO);
        router.applyPayees();
        assertEq(router.paidUntil(TAG), until, "paidUntil unchanged");
        assertEq(usdc.balanceOf(ops), opsGot, "old payee keeps what it got");
        // and the new price applies to the next payment only
        vmx.prank(payer);
        router.pay(TAG, SOLO, 1, type(uint256).max);
        assertEq(router.paidUntil(TAG), until + 1 days, "next payment uses the new period");
        assertEq(usdc.balanceOf(address(0xBB)), 100e6, "next payment uses the new price");
    }

    function test_pay_above_signed_max_reverts() public {
        vmx.prank(payer);
        router.pay(TAG, SOLO, 1, 19e6); // the quoted total is accepted
        // a queued price rise lands between the payer's quote and the payment
        _setPlan(SOLO, SubscriptionRouter.Plan(25e6, 30 days, true));
        uint256 before = usdc.balanceOf(payer);
        vmx.prank(payer);
        vmx.expectRevert(SubscriptionRouter.OverMax.selector);
        router.pay(TAG, SOLO, 1, 19e6);
        assertEq(usdc.balanceOf(payer), before, "nothing taken");
        vmx.prank(payer);
        router.pay(TAG, SOLO, 1, 25e6);
        assertEq(before - usdc.balanceOf(payer), 25e6, "pays the price the payer agreed to");
    }

    function test_rescue_moves_only_stray_funds() public {
        vmx.prank(payer);
        router.pay(TAG, SOLO, 1, 19e6);
        assertEq(usdc.balanceOf(address(router)), 0, "router holds nothing after a payment");
        uint256 paidOut = _payees();
        usdc.mint(address(router), 7e6); // a donation or a mistaken transfer
        vmx.expectRevert(Owned2Step.NotOwner.selector);
        router.rescue(address(usdc), address(0xD0));
        vmx.prank(safe);
        vmx.expectRevert(SubscriptionRouter.ZeroPayee.selector);
        router.rescue(address(usdc), address(0));
        vmx.prank(safe);
        assertEq(router.rescue(address(usdc), address(0xD0)), 7e6, "rescued amount");
        assertEq(usdc.balanceOf(address(0xD0)), 7e6, "stray funds reach the named address");
        assertEq(usdc.balanceOf(address(router)), 0, "router is empty again");
        assertEq(_payees(), paidOut, "payees untouched");
    }

    // R6 (mock with the real USDC domain)
    /// Elysium's bridged USDC has no EIP-3009 (checked live 2026-11-27), so the router has no authorization path:
    /// paying is the approve-then-pay flow only.
    function test_no_authorization_entry_point() public view {
        bytes memory code = address(router).code;
        bytes4 gone = bytes4(
            keccak256("payWithAuthorization(bytes32,uint8,uint8,address,uint256,uint256,bytes32,uint8,bytes32,bytes32)")
        );
        assertFalse(_contains(code, abi.encodePacked(bytes1(0x63), gone)), "no EIP-3009 entry point");
        assertFalse(
            _contains(code, abi.encodePacked(bytes1(0x63), bytes4(0xef55bec6))), "never calls receiveWithAuthorization"
        );
    }

    // R7
    function test_no_link_to_vaults() public view {
        bytes4[14] memory sels = [
            AgentVaultFactory.open.selector,
            AgentVaultFactory.openBySig.selector,
            AgentVaultFactory.withdrawBySig.selector,
            AgentVaultFactory.revokeBySig.selector,
            AgentVaultFactory.bindHyperCoreAccountBySig.selector,
            AgentVaultFactory.vaultOf.selector,
            bytes4(keccak256("ownerOf(address)")),
            AgentVaultFactory.digest.selector,
            AgentVault.withdraw.selector,
            AgentVault.swap.selector,
            AgentVault.revoke.selector,
            AgentVault.setPolicy.selector,
            AgentVault.bindHyperCoreAccount.selector,
            AgentVault.init.selector
        ];
        bytes memory code = address(router).code;
        assertGt(code.length, 0, "router has code");
        for (uint256 i; i < sels.length; i++) {
            bytes memory needle = abi.encodePacked(bytes1(0x63), sels[i]); // PUSH4 <selector>
            assertFalse(_contains(code, needle), "router bytecode references a vault or factory function");
        }
        // Sanity: the scan does find the router's own entry points.
        assertTrue(_contains(code, abi.encodePacked(bytes1(0x63), SubscriptionRouter.pay.selector)), "scan works");
    }

    function _contains(bytes memory hay, bytes memory needle) internal pure returns (bool) {
        if (needle.length > hay.length) return false;
        for (uint256 i; i <= hay.length - needle.length; i++) {
            bool hit = true;
            for (uint256 j; j < needle.length; j++) {
                if (hay[i + j] != needle[j]) {
                    hit = false;
                    break;
                }
            }
            if (hit) return true;
        }
        return false;
    }
}
