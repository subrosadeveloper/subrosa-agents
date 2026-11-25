// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {TestBase} from "./utils/TestBase.sol";
import {vmx} from "./utils/VmExt.sol";
import {SubscriptionRouter} from "../src/SubscriptionRouter.sol";
import {AgentVault} from "../src/AgentVault.sol";
import {AgentVaultFactory} from "../src/AgentVaultFactory.sol";
import {IERC20} from "../src/interfaces/IERC20.sol";
import {Owned2Step} from "../src/utils/Owned2Step.sol";
import {MockUSDG} from "../src/mocks/MockUSDG.sol";
import {SafeTransferLib} from "../src/libraries/SafeTransferLib.sol";

abstract contract RouterBase is TestBase {
    bytes32 internal constant RECEIVE_TYPEHASH = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );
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

    function _authSig(
        bytes32 domainSep,
        uint256 pk,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce
    ) internal view returns (uint8 v, bytes32 r, bytes32 s) {
        bytes32 sh = keccak256(
            abi.encode(RECEIVE_TYPEHASH, vmx.addr(pk), address(router), value, validAfter, validBefore, nonce)
        );
        return vmx.sign(pk, keccak256(abi.encodePacked("\x19\x01", domainSep, sh)));
    }
}

/// @notice Random payers pay random plans by both paths; ghost totals let the invariants check that the router
///         ends every call with nothing and every unit paid reached a payee.
contract RouterHandler {
    SubscriptionRouter public router;
    MockUSDG public usdg;
    uint256 public paidTotal;
    uint256 internal salt;

    constructor(SubscriptionRouter r, MockUSDG u) {
        (router, usdg) = (r, u);
    }

    function pay(uint256 who, bytes32 tag, uint8 planId, uint8 periods) external {
        address payer = address(uint160(0x1000 + (who % 16)));
        planId = 1 + (planId % 2);
        periods = 1 + (periods % 12);
        (uint96 price,,) = router.plans(planId);
        uint256 amount = uint256(price) * periods;
        usdg.mint(payer, amount);
        vmx.startPrank(payer);
        usdg.approve(address(router), amount);
        router.pay(tag, planId, periods, type(uint256).max);
        vmx.stopPrank();
        paidTotal += amount;
    }

    function payBySig(uint256 pkSeed, bytes32 tag, uint8 planId, uint8 periods) external {
        uint256 pk = 1 + (pkSeed % 1e18);
        address payer = vmx.addr(pk);
        planId = 1 + (planId % 2);
        periods = 1 + (periods % 12);
        (uint96 price,,) = router.plans(planId);
        uint256 amount = uint256(price) * periods;
        usdg.mint(payer, amount);
        bytes32 s_ = bytes32(++salt);
        bytes32 nonce = router.authNonce(tag, planId, periods, s_);
        bytes32 sh = keccak256(
            abi.encode(
                usdg.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(),
                payer,
                address(router),
                amount,
                0,
                block.timestamp + 1 hours,
                nonce
            )
        );
        (uint8 v, bytes32 r, bytes32 s) =
            vmx.sign(pk, keccak256(abi.encodePacked("\x19\x01", usdg.DOMAIN_SEPARATOR(), sh)));
        router.payWithAuthorization(tag, planId, periods, payer, 0, block.timestamp + 1 hours, s_, v, r, s);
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
    MockUSDG internal usdg;
    RouterHandler internal handler;
    uint256 internal payerPk = 0xBA7E5;
    address internal payer;
    bytes32 internal constant TAG = keccak256("account-commitment");

    function setUp() public {
        vmx.warp(1_794_236_400);
        usdg = new MockUSDG();
        _deploy(IERC20(address(usdg)));
        payer = vmx.addr(payerPk);
        usdg.mint(payer, 10_000e6);
        vmx.prank(payer);
        usdg.approve(address(router), type(uint256).max);
        handler = new RouterHandler(router, usdg);
    }

    function targetContracts() public view returns (address[] memory t) {
        t = new address[](1);
        t[0] = address(handler);
    }

    function _payees() internal view returns (uint256) {
        return usdg.balanceOf(ops) + usdg.balanceOf(treasury) + usdg.balanceOf(perks) + usdg.balanceOf(burnTo);
    }

    // R1
    function testFuzz_split_exact(uint96 price, uint8 periods) public {
        price = uint96(bound(price, 1, router.MAX_PRICE_USD6()));
        periods = uint8(bound(periods, 1, 12));
        _setPlan(7, SubscriptionRouter.Plan(price, 30 days, true));
        uint256 amount = uint256(price) * periods;
        usdg.mint(payer, amount);
        vmx.prank(payer);
        router.pay(TAG, 7, periods, type(uint256).max);

        uint256 t = amount * 10 / 100;
        uint256 p = amount * 5 / 100;
        uint256 b = amount * 5 / 100;
        assertEq(usdg.balanceOf(treasury), t, "treasury 10%");
        assertEq(usdg.balanceOf(perks), p, "perks 5%");
        assertEq(usdg.balanceOf(burnTo), b, "burn 5%");
        assertEq(usdg.balanceOf(ops), amount - (t + p + b), "ops remainder");
        assertEq(_payees(), amount, "sum == amount");
        assertEq(usdg.balanceOf(address(router)), 0, "router empty");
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
        assertEq(usdg.balanceOf(address(router)), 0, "router holds USDG");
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
        uint256 before = usdg.balanceOf(payer);
        vmx.prank(safe);
        vmx.expectRevert(SafeTransferLib.TransferFromFailed.selector);
        router.pay(TAG, SOLO, 1, type(uint256).max);

        // A past payment cannot be changed: repricing, retiming or new payees leave paidUntil and payouts as they were.
        vmx.prank(payer);
        router.pay(TAG, SOLO, 1, type(uint256).max);
        uint64 until = router.paidUntil(TAG);
        uint256 opsGot = usdg.balanceOf(ops);
        vmx.startPrank(safe);
        router.queuePlan(SOLO, SubscriptionRouter.Plan(1_000e6, 1 days, true));
        router.queuePayees(address(0xAA), address(0xBB), address(0xCC), address(0xDD));
        vmx.stopPrank();
        vmx.warp(block.timestamp + router.DELAY());
        router.applyPlan(SOLO);
        router.applyPayees();
        assertEq(router.paidUntil(TAG), until, "paidUntil unchanged");
        assertEq(usdg.balanceOf(ops), opsGot, "old payee keeps what it got");
        // and the new price applies to the next payment only
        vmx.prank(payer);
        router.pay(TAG, SOLO, 1, type(uint256).max);
        assertEq(router.paidUntil(TAG), until + 1 days, "next payment uses the new period");
        assertEq(usdg.balanceOf(address(0xBB)), 100e6, "next payment uses the new price");
    }

    function test_pay_above_signed_max_reverts() public {
        vmx.prank(payer);
        router.pay(TAG, SOLO, 1, 19e6); // the quoted total is accepted
        // a queued price rise lands between the payer's quote and the payment
        _setPlan(SOLO, SubscriptionRouter.Plan(25e6, 30 days, true));
        uint256 before = usdg.balanceOf(payer);
        vmx.prank(payer);
        vmx.expectRevert(SubscriptionRouter.OverMax.selector);
        router.pay(TAG, SOLO, 1, 19e6);
        assertEq(usdg.balanceOf(payer), before, "nothing taken");
        vmx.prank(payer);
        router.pay(TAG, SOLO, 1, 25e6);
        assertEq(before - usdg.balanceOf(payer), 25e6, "pays the price the payer agreed to");
    }

    function test_changed_period_invalidates_signed_nonce() public {
        bytes32 salt = keccak256("s-period");
        uint256 deadline = block.timestamp + 30 days;
        (uint8 v, bytes32 r, bytes32 s) =
            _authSig(usdg.DOMAIN_SEPARATOR(), payerPk, 49e6, 0, deadline, router.authNonce(TAG, PLUS, 1, salt));
        // same price, a much shorter period: the signature was for 30 days of service
        _setPlan(PLUS, SubscriptionRouter.Plan(49e6, 1 days, true));
        uint256 before = usdg.balanceOf(payer);
        vmx.expectRevert(MockUSDG.InvalidSignature.selector);
        router.payWithAuthorization(TAG, PLUS, 1, payer, 0, deadline, salt, v, r, s);
        assertEq(usdg.balanceOf(payer), before, "nothing taken");
        assertEq(router.paidUntil(TAG), 0, "nothing credited");
    }

    function test_rescue_moves_only_stray_funds() public {
        vmx.prank(payer);
        router.pay(TAG, SOLO, 1, 19e6);
        assertEq(usdg.balanceOf(address(router)), 0, "router holds nothing after a payment");
        uint256 paidOut = _payees();
        usdg.mint(address(router), 7e6); // a donation or a mistaken transfer
        vmx.expectRevert(Owned2Step.NotOwner.selector);
        router.rescue(address(usdg), address(0xD0));
        vmx.prank(safe);
        vmx.expectRevert(SubscriptionRouter.ZeroPayee.selector);
        router.rescue(address(usdg), address(0));
        vmx.prank(safe);
        assertEq(router.rescue(address(usdg), address(0xD0)), 7e6, "rescued amount");
        assertEq(usdg.balanceOf(address(0xD0)), 7e6, "stray funds reach the named address");
        assertEq(usdg.balanceOf(address(router)), 0, "router is empty again");
        assertEq(_payees(), paidOut, "payees untouched");
    }

    // R6 (mock with the real USDG domain)
    function test_pay_with_authorization() public {
        assertEq(keccak256(bytes(usdg.name())), keccak256("Global Dollar"), "mock domain name");
        bytes32 salt = keccak256("s1");
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) =
            _authSig(usdg.DOMAIN_SEPARATOR(), payerPk, 49e6, 0, deadline, router.authNonce(TAG, PLUS, 1, salt));
        // A relayer cannot re-point the signature at another tag, plan or period count.
        vmx.expectRevert(MockUSDG.InvalidSignature.selector);
        router.payWithAuthorization(keccak256("other"), PLUS, 1, payer, 0, deadline, salt, v, r, s);
        vmx.expectRevert(MockUSDG.InvalidSignature.selector);
        router.payWithAuthorization(TAG, SOLO, 1, payer, 0, deadline, salt, v, r, s);

        uint256 before = usdg.balanceOf(payer);
        router.payWithAuthorization(TAG, PLUS, 1, payer, 0, deadline, salt, v, r, s);
        assertEq(before - usdg.balanceOf(payer), 49e6, "payer charged once");
        assertEq(_payees(), 49e6, "split paid out");
        assertEq(usdg.balanceOf(address(router)), 0, "router empty");
        assertEq(router.paidUntil(TAG), block.timestamp + 30 days, "paid");

        vmx.expectRevert(MockUSDG.AuthorizationUsed.selector);
        router.payWithAuthorization(TAG, PLUS, 1, payer, 0, deadline, salt, v, r, s);
    }

    // R7
    function test_no_link_to_vaults() public view {
        bytes4[15] memory sels = [
            AgentVaultFactory.open.selector,
            AgentVaultFactory.openBySig.selector,
            AgentVaultFactory.withdrawBySig.selector,
            AgentVaultFactory.revokeBySig.selector,
            AgentVaultFactory.setVenueAccountBySig.selector,
            AgentVaultFactory.vaultOf.selector,
            bytes4(keccak256("ownerOf(address)")),
            AgentVaultFactory.digest.selector,
            AgentVault.withdraw.selector,
            AgentVault.swap.selector,
            AgentVault.fundVenue.selector,
            AgentVault.revoke.selector,
            AgentVault.setPolicy.selector,
            AgentVault.setVenueAccount.selector,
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

/// @notice R6 on a fork against real USDG. Skips when RHC_RPC_URL is unset.
contract SubscriptionRouterForkTest is RouterBase {
    address internal constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    uint256 internal payerPk = 0xBA7E5;
    bool internal forked;

    function setUp() public {
        string memory url = vmx.envOr("RHC_RPC_URL", string(""));
        if (bytes(url).length == 0) return;
        vmx.createSelectFork(url);
        forked = true;
        _deploy(IERC20(USDG));
    }

    function test_fork_pay_with_authorization() public {
        if (!forked) {
            vmx.skip(true);
            return;
        }
        address payer = vmx.addr(payerPk);
        vmx.store(USDG, keccak256(abi.encode(payer, uint256(1))), bytes32(uint256(1_000e6)));
        assertEq(IERC20(USDG).balanceOf(payer), 1_000e6, "USDG balance slot 1");

        bytes32 domainSep = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Global Dollar"),
                keccak256("1"),
                uint256(4663),
                USDG
            )
        );
        (bool ok, bytes memory ret) = USDG.staticcall(abi.encodeWithSignature("DOMAIN_SEPARATOR()"));
        assertTrue(ok, "DOMAIN_SEPARATOR readable");
        assertEq(abi.decode(ret, (bytes32)), domainSep, "real USDG domain = Global Dollar / 1 / 4663");

        bytes32 tag = keccak256("fork-account");
        bytes32 salt = keccak256("fork-salt");
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) =
            _authSig(domainSep, payerPk, 3 * 19e6, 0, deadline, router.authNonce(tag, SOLO, 3, salt));

        vmx.prank(address(0x7E1A)); // any relayer
        router.payWithAuthorization(tag, SOLO, 3, payer, 0, deadline, salt, v, r, s);

        assertEq(IERC20(USDG).balanceOf(payer), 1_000e6 - 57e6, "payer charged");
        assertEq(IERC20(USDG).balanceOf(treasury), 5_700_000, "treasury 10%");
        assertEq(IERC20(USDG).balanceOf(perks), 2_850_000, "perks 5%");
        assertEq(IERC20(USDG).balanceOf(burnTo), 2_850_000, "burn 5%");
        assertEq(IERC20(USDG).balanceOf(ops), 57e6 - 11_400_000, "ops rest");
        assertEq(IERC20(USDG).balanceOf(address(router)), 0, "router empty");
        assertEq(router.paidUntil(tag), block.timestamp + 90 days, "paid 3 periods");
    }
}
