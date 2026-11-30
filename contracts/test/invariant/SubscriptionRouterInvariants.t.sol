// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {TestBase} from "../utils/TestBase.sol";
import {vmx} from "../utils/VmExt.sol";
import {SubscriptionRouter} from "../../src/SubscriptionRouter.sol";
import {IERC20} from "../../src/interfaces/IERC20.sol";
import {MockUSDC} from "../../src/mocks/MockUSDC.sol";

/// @notice Drives the router through random payments (valid, over the payer's max, bad periods, inactive plans),
///         plan and payee changes (queued, applied early, in the window or after it expired, cancelled), plans taken off sale, stray USDC sent
///         in and rescued, ownership hand-overs, and outsider calls to every owner function. A ghost model keeps
///         every plan, payee, paid-until date and balance; any success the rules forbid, or any refusal of a call the
///         rules allow, is counted.
contract RouterInvHandler {
    SubscriptionRouter public router;
    MockUSDC public usdc;
    address[6] public pool; //    payee addresses (the first four are the payees at deploy)
    address[4] public payers;
    address[3] public owners;
    address public attacker;
    address public sink; //       where rescued strays go (never a payee or a payer)
    uint8 internal constant IDS = 4;
    uint8 internal constant TAGS = 4;

    // ghost model
    mapping(uint8 => uint96) public gPrice;
    mapping(uint8 => uint32) public gPeriod;
    mapping(uint8 => bool) public gActive;
    mapping(uint8 => uint64) public gPlanEta;
    mapping(uint8 => uint96) public gPendPrice;
    mapping(uint8 => uint32) public gPendPeriod;
    address[4] public gPayees; //  ops, treasury, perks, burn
    address[4] public gPendPayees;
    uint64 public gPayeesEta;
    mapping(bytes32 => uint64) public gPaidUntil;
    mapping(address => uint256) public gBal; // expected USDC balance of every pool address, payer and the sink
    address public gOwner;
    address public gPendingOwner;
    uint256 public paidTotal;
    uint256 public donated;
    uint256 public rescued;
    uint256 public minted;

    // counters
    uint256 public unauthorized; // an owner-only call that succeeded from someone else, or a forbidden success
    uint256 public stuck; //        an allowed call that reverted
    uint256 public mischarged; //   a payment that took other than exactly the quote from the payer
    uint256 public pays; //         successful payments
    uint256 public payTries;
    uint256 public refusedInactive; // payments refused because the plan was off sale
    uint256 public refusedExpired; //  applies refused because the change was past eta + GRACE

    constructor(SubscriptionRouter r, MockUSDC u, address[6] memory pool_, address[3] memory owners_) {
        (router, usdc, pool, owners) = (r, u, pool_, owners_);
        for (uint256 i; i < 4; i++) {
            payers[i] = address(uint160(0x1000 + i));
        }
        attacker = address(0xBAD);
        sink = address(0x51CC);
        for (uint8 id; id < IDS; id++) {
            (uint96 p, uint32 s, bool a) = router.plans(id);
            (gPrice[id], gPeriod[id], gActive[id]) = (p, s, a);
        }
        gPayees = [router.ops(), router.treasury(), router.perks(), router.burn()];
        gOwner = router.owner();
    }

    function tag(uint256 i) public pure returns (bytes32) {
        return keccak256(abi.encode("tag", i % TAGS));
    }

    function _h(uint256 seed) internal pure returns (uint256) {
        return uint256(keccak256(abi.encode(seed)));
    }

    // ───────────────────────────── pay ─────────────────────────────

    /// A payer pays a random plan for 0 to 13 periods; one try in five sets maxAmount one unit under the quote.
    /// The payer holds the quote plus a little and an open allowance, so an over-charge would show.
    function pay(uint256 who, uint256 t, uint8 id, uint8 periods, uint256 seed) external {
        id = id % IDS;
        periods = periods % 14;
        uint256 quote = uint256(gPrice[id]) * periods;
        seed = _h(seed);
        uint256 maxAmount = (seed % 5 == 0 && quote > 0) ? quote - 1 : quote + seed % 3;
        _pay(payers[who % 4], tag(t), id, periods, maxAmount, (seed >> 8) % 1_000);
    }

    /// A bounded payment that must go through, so no run is vacuous: it pays the first plan on sale from a random
    /// start for 1 to 12 periods at exactly the quote. When every plan is off sale, the owner first puts one back on
    /// sale by the public path (queue a valid plan, wait out DELAY, anyone applies). A refusal counts as stuck.
    function payActive(uint256 who, uint256 t, uint8 start, uint8 periods, uint256 seed) external {
        seed = _h(seed);
        uint8 id = IDS;
        for (uint8 k; k < IDS; k++) {
            uint8 c = uint8((uint256(start) + k) % IDS);
            if (gActive[c] && gPrice[c] > 0) {
                id = c;
                break;
            }
        }
        if (id == IDS) id = _relist(uint8(start % IDS), seed);
        periods = 1 + periods % 12;
        uint256 quote = uint256(gPrice[id]) * periods;
        _pay(payers[who % 4], tag(t), id, periods, quote, (seed >> 8) % 1_000);
    }

    /// Queue a valid plan on `id`, warp to its eta and apply it, keeping the model in step.
    function _relist(uint8 id, uint256 seed) internal returns (uint8) {
        _queuePlan(id, uint96(seed >> 8), uint32(seed >> 128), 5);
        uint64 eta = gPlanEta[id];
        if (block.timestamp < eta) vmx.warp(eta);
        try router.applyPlan(id) {
            (gPrice[id], gPeriod[id], gActive[id]) = (gPendPrice[id], gPendPeriod[id], true);
            gPlanEta[id] = 0;
        } catch {
            stuck++;
        }
        return id;
    }

    function _pay(address payer, bytes32 tg, uint8 id, uint8 periods, uint256 maxAmount, uint256 extra) internal {
        payTries++;
        uint256 quote = uint256(gPrice[id]) * periods;
        bool allowed = gActive[id] && periods >= 1 && periods <= 12 && maxAmount >= quote;
        usdc.mint(payer, quote + extra);
        minted += quote + extra;
        gBal[payer] += quote + extra;
        vmx.prank(payer);
        usdc.approve(address(router), type(uint256).max);
        uint256 before = usdc.balanceOf(payer);
        vmx.prank(payer);
        try router.pay(tg, id, periods, maxAmount) {
            if (!allowed) unauthorized++;
            if (before - usdc.balanceOf(payer) != quote) mischarged++;
            pays++;
            uint64 start = gPaidUntil[tg] < block.timestamp ? uint64(block.timestamp) : gPaidUntil[tg];
            gPaidUntil[tg] = start + uint64(gPeriod[id]) * periods;
            gBal[payer] -= quote;
            _credit(quote);
        } catch {
            if (allowed) stuck++;
            else if (!gActive[id]) refusedInactive++;
        }
    }

    /// The split by the published rule, computed here independently of the router's splitOf.
    function _credit(uint256 amount) internal {
        uint256 t = amount * 1_000 / 10_000;
        uint256 p = amount * 500 / 10_000;
        uint256 b = amount * 500 / 10_000;
        gBal[gPayees[0]] += amount - t - p - b;
        gBal[gPayees[1]] += t;
        gBal[gPayees[2]] += p;
        gBal[gPayees[3]] += b;
        paidTotal += amount;
    }

    /// Someone with no funds pays on any tag while every payer has an open allowance: it must never spend a
    /// payer's USDC (pay takes from msg.sender only).
    function attackerPays(uint256 t, uint8 id, uint8 periods) external {
        payTries++;
        id = id % IDS;
        periods = 1 + periods % 12;
        vmx.prank(attacker);
        try router.pay(tag(t), id, periods, type(uint256).max) {
            if (uint256(gPrice[id]) * periods > 0) unauthorized++;
        } catch {}
    }

    // ───────────────────────────── plans ─────────────────────────────

    function queuePlan(uint8 id, uint96 price, uint32 period, uint8 bad) external {
        id = id % IDS;
        _queuePlan(id, price, period, bad);
    }

    function _queuePlan(uint8 id, uint96 price, uint32 period, uint8 bad) internal {
        uint96 maxP = router.MAX_PRICE_USD6();
        uint32 lo = router.MIN_PERIOD();
        uint32 hi = router.MAX_PERIOD();
        price = uint96(1 + price % maxP);
        period = lo + period % (hi - lo + 1);
        bool active = true;
        uint256 kind = bad % 8; // 0 to 4: one bad field each; 5 to 7: valid
        if (kind == 0) price = 0;
        else if (kind == 1) price = maxP + 1;
        else if (kind == 2) period = lo - 1;
        else if (kind == 3) period = hi + 1;
        else if (kind == 4) active = false;
        vmx.prank(gOwner);
        try router.queuePlan(id, SubscriptionRouter.Plan(price, period, active)) {
            if (kind < 5) unauthorized++;
            gPlanEta[id] = uint64(block.timestamp) + router.DELAY();
            (gPendPrice[id], gPendPeriod[id]) = (price, period);
        } catch {
            if (kind >= 5) stuck++;
        }
    }

    /// Anyone applies; before an apply, usually warp to a point from 1 day before the eta to 3 days after it.
    function applyPlan(uint8 id, uint256 seed) external {
        id = id % IDS;
        seed = _h(seed);
        if (gPlanEta[id] == 0 && seed % 8 != 7) _queuePlan(id, uint96(seed >> 8), uint32(seed >> 128), 5);
        _warpNear(gPlanEta[id], seed);
        uint64 eta = gPlanEta[id];
        bool allowed = _inWindow(eta);
        vmx.prank(address(uint160(0x7000 + seed % 7)));
        try router.applyPlan(id) {
            if (!allowed) unauthorized++;
            (gPrice[id], gPeriod[id], gActive[id]) = (gPendPrice[id], gPendPeriod[id], true);
            gPlanEta[id] = 0;
        } catch {
            if (allowed) stuck++;
            else if (_expired(eta)) refusedExpired++;
        }
    }

    function cancelPlan(uint8 id) external {
        id = id % IDS;
        vmx.prank(gOwner);
        try router.cancelQueuedPlan(id) {
            if (gPlanEta[id] == 0) unauthorized++;
            gPlanEta[id] = 0;
        } catch {
            if (gPlanEta[id] != 0) stuck++;
        }
    }

    /// Taking a plan off sale (the router's only stop switch) is instant, drops its queued change and blocks new
    /// payments on that plan only: other plans, paid time and payees are untouched (checked by the model).
    function deactivatePlan(uint8 id, uint8 dice) external {
        if (dice % 3 != 0) return;
        id = id % IDS;
        vmx.prank(gOwner);
        try router.deactivatePlan(id) {
            gActive[id] = false;
            gPlanEta[id] = 0;
        } catch {
            stuck++;
        }
    }

    // ───────────────────────────── payees ─────────────────────────────

    function _pick(uint256 seed) internal view returns (address[4] memory a) {
        for (uint256 i; i < 4; i++) {
            a[i] = pool[(seed >> (i * 8)) % 6];
        }
    }

    function queuePayees(uint256 seed, bool zero) external {
        _queuePayees(_h(seed), zero);
    }

    function _queuePayees(uint256 seed, bool zero) internal {
        address[4] memory a = _pick(seed);
        if (zero) a[(seed >> 40) % 4] = address(0);
        vmx.prank(gOwner);
        try router.queuePayees(a[0], a[1], a[2], a[3]) {
            if (zero) unauthorized++;
            gPendPayees = a;
            gPayeesEta = uint64(block.timestamp) + router.DELAY();
        } catch {
            if (!zero) stuck++;
        }
    }

    function applyPayees(uint256 seed) external {
        seed = _h(seed);
        if (gPayeesEta == 0 && seed % 8 != 7) _queuePayees(seed >> 8, false);
        _warpNear(gPayeesEta, seed);
        uint64 eta = gPayeesEta;
        bool allowed = _inWindow(eta);
        try router.applyPayees() {
            if (!allowed) unauthorized++;
            gPayees = gPendPayees;
            gPayeesEta = 0;
        } catch {
            if (allowed) stuck++;
            else if (_expired(eta)) refusedExpired++;
        }
    }

    function cancelPayees() external {
        vmx.prank(gOwner);
        try router.cancelQueuedPayees() {
            if (gPayeesEta == 0) unauthorized++;
            gPayeesEta = 0;
        } catch {
            if (gPayeesEta != 0) stuck++;
        }
    }

    // ───────────────────────────── strays ─────────────────────────────

    /// USDC sent straight to the router by mistake: it is not a payment and must not count as one.
    function donate(uint256 amount) external {
        amount = amount % 10_000e6;
        usdc.mint(address(router), amount);
        minted += amount;
        donated += amount;
    }

    function rescue() external {
        uint256 bal = usdc.balanceOf(address(router));
        vmx.prank(gOwner);
        try router.rescue(address(usdc), sink) returns (uint256 got) {
            if (got != bal) unauthorized++;
            rescued += got;
            gBal[sink] += got;
        } catch {
            stuck++;
        }
    }

    // ───────────────────────────── ownership and outsiders ─────────────────────────────

    function transferOwnership(uint256 k) external {
        address to = owners[k % 3];
        vmx.prank(gOwner);
        try router.transferOwnership(to) {
            gPendingOwner = to;
        } catch {
            stuck++;
        }
    }

    function acceptOwnership(bool byPending) external {
        address who = byPending && gPendingOwner != address(0) ? gPendingOwner : attacker;
        vmx.prank(who);
        try router.acceptOwnership() {
            if (who != gPendingOwner) unauthorized++;
            gOwner = who;
            gPendingOwner = address(0);
        } catch {
            if (who == gPendingOwner) stuck++;
        }
    }

    /// The attacker or a payer calls one owner-only function; every one must refuse.
    function intrude(uint256 sel, uint8 id, bool asPayer) external {
        address who = asPayer ? payers[sel % 4] : attacker;
        uint256 s = sel % 9;
        bytes memory data;
        if (s == 0) {
            data = abi.encodeCall(SubscriptionRouter.queuePlan, (id, SubscriptionRouter.Plan(1e6, 1 days, true)));
        } else if (s == 1) {
            data = abi.encodeCall(SubscriptionRouter.cancelQueuedPlan, (id));
        } else if (s == 2) {
            data = abi.encodeCall(SubscriptionRouter.deactivatePlan, (id));
        } else if (s == 3) {
            data = abi.encodeCall(SubscriptionRouter.queuePayees, (who, who, who, who));
        } else if (s == 4) {
            data = abi.encodeCall(SubscriptionRouter.cancelQueuedPayees, ());
        } else if (s == 5) {
            data = abi.encodeCall(SubscriptionRouter.rescue, (address(usdc), who));
        } else if (s == 6) {
            data = abi.encodeWithSignature("transferOwnership(address)", who);
        } else if (s == 7) {
            data = abi.encodeWithSignature("acceptOwnership()");
        } else {
            data = abi.encodeCall(SubscriptionRouter.rescue, (address(usdc), sink));
        }
        vmx.prank(who); // the prank covers only the next call, so the calldata is built first
        (bool ok,) = address(router).call(data);
        if (ok) unauthorized++;
    }

    function warp(uint32 secs) external {
        vmx.warp(block.timestamp + secs % 60 days);
    }

    /// The model's rule, written from the spec (not the router's code): a queued change applies from its eta
    /// until eta + GRACE (14 days, the registry's window) and is dead after that until queued again.
    function _inWindow(uint64 eta) internal view returns (bool) {
        return eta != 0 && block.timestamp >= eta && block.timestamp <= uint256(eta) + 14 days;
    }

    function _expired(uint64 eta) internal view returns (bool) {
        return eta != 0 && block.timestamp > uint256(eta) + 14 days;
    }

    /// Usually warp to a point from 1 day before the eta to 3 days after it; one try in four instead lands from
    /// 1 day before the end of the window to 2 days after it, so both edges of eta + GRACE are hit.
    function _warpNear(uint64 eta, uint256 seed) internal {
        if (eta == 0 || seed % 8 == 0) return;
        uint256 lo = eta > 1 days ? eta - 1 days : 0;
        if ((seed >> 4) % 4 == 0) lo += 14 days;
        uint256 to = lo + (seed >> 16) % 4 days;
        if (to > block.timestamp) vmx.warp(to);
    }
}

contract SubscriptionRouterInvariantTest is TestBase {
    SubscriptionRouter internal router;
    MockUSDC internal usdc;
    RouterInvHandler internal handler;
    uint256 internal setupPays;
    uint256 internal setupTries;
    address internal safe = address(0x5AFE);
    address[6] internal pool =
        [address(0x0905), address(0x7EA5), address(0x9E85), address(0xB024), address(0xA11), address(0xA12)];

    function setUp() public {
        vmx.warp(1_794_236_400);
        usdc = new MockUSDC();
        router = new SubscriptionRouter(safe, IERC20(address(usdc)), pool[0], pool[1], pool[2], pool[3]);
        vmx.startPrank(safe);
        router.queuePlan(1, SubscriptionRouter.Plan(19e6, 30 days, true));
        router.queuePlan(2, SubscriptionRouter.Plan(49e6, 30 days, true));
        vmx.stopPrank();
        vmx.warp(block.timestamp + router.DELAY());
        router.applyPlan(1);
        router.applyPlan(2);
        handler = new RouterInvHandler(router, usdc, pool, [safe, address(0x5AFE2), address(0x5AFE3)]);
        handler.payActive(0, 0, 1, 0, 0); // one real payment before any run: plan 1, one period, exact quote
        require(handler.pays() == 1 && handler.stuck() == 0, "setUp payment did not go through");
        (setupPays, setupTries) = (handler.pays(), handler.payTries());
    }

    function targetContracts() public view returns (address[] memory t) {
        t = new address[](1);
        t[0] = address(handler);
    }

    /// @notice Only the current owner changed anything, and ownership moved only by the pending owner accepting.
    ///         No bad plan, zero payee, early apply or apply after eta + GRACE ever got through.
    function invariant_router_only_owner() public view {
        assertEq(handler.unauthorized(), 0, "a forbidden call succeeded");
        assertEq(router.owner(), handler.gOwner(), "owner moved off the model");
        assertEq(router.pendingOwner(), handler.gPendingOwner(), "pending owner moved off the model");
    }

    /// @notice Every payment took exactly its quote from the payer; every allowed call went through (a plan taken
    ///         off sale blocks only payments on that plan, and the owner has no switch that blocks anything else).
    function invariant_router_pay_rules() public view {
        assertEq(handler.mischarged(), 0, "a payer was charged other than the quote");
        assertEq(handler.stuck(), 0, "an allowed call was refused");
    }

    /// @notice Nothing is created or lost: every payee, payer and the rescue sink hold exactly what the model says,
    ///         payees together hold exactly what was paid, the router holds only strays (sent in minus rescued), and
    ///         the total of all holders equals everything minted.
    function invariant_router_accounting_conserves() public view {
        uint256 sum;
        for (uint256 i; i < 6; i++) {
            uint256 b = usdc.balanceOf(pool[i]);
            assertEq(b, handler.gBal(pool[i]), "payee balance off the model");
            sum += b;
        }
        assertEq(sum, handler.paidTotal(), "payees hold other than what was paid");
        uint256 payersSum;
        for (uint256 i; i < 4; i++) {
            address p = handler.payers(i);
            assertEq(usdc.balanceOf(p), handler.gBal(p), "payer balance off the model");
            payersSum += usdc.balanceOf(p);
        }
        assertEq(usdc.balanceOf(handler.sink()), handler.rescued(), "sink off the model");
        assertEq(usdc.balanceOf(address(router)), handler.donated() - handler.rescued(), "router holds a payment");
        assertEq(
            sum + payersSum + usdc.balanceOf(handler.sink()) + usdc.balanceOf(address(router)),
            handler.minted(),
            "units created or lost"
        );
    }

    /// @notice Paid time matches the model: it only grows by a payment, extends from now when lapsed and from the
    ///         old date when active; no owner action (reprice, retime, deactivate, payees, rescue) moves it.
    function invariant_router_paid_time() public view {
        for (uint256 i; i < 4; i++) {
            bytes32 tg = handler.tag(i);
            assertEq(uint256(router.paidUntil(tg)), uint256(handler.gPaidUntil(tg)), "paidUntil off the model");
        }
    }

    /// @notice Plans and payees match the model: a change lands only when applied after its delay and no later than
    ///         eta + GRACE; an expired change stays queued (dead) until cancelled or queued again.
    function invariant_router_plans_and_payees() public view {
        for (uint8 id; id < 4; id++) {
            (uint96 p, uint32 s, bool a) = router.plans(id);
            assertEq(uint256(p), uint256(handler.gPrice(id)), "price off the model");
            assertEq(uint256(s), uint256(handler.gPeriod(id)), "period off the model");
            assertEq(a, handler.gActive(id), "active off the model");
            (, uint64 eta) = router.pendingPlan(id);
            assertEq(uint256(eta), uint256(handler.gPlanEta(id)), "plan eta off the model");
        }
        assertEq(router.ops(), handler.gPayees(0), "ops off the model");
        assertEq(router.treasury(), handler.gPayees(1), "treasury off the model");
        assertEq(router.perks(), handler.gPayees(2), "perks off the model");
        assertEq(router.burn(), handler.gPayees(3), "burn off the model");
    }

    /// @notice Not vacuous: every run starts from one real payment (made in setUp through the handler, so the
    ///         accounting invariant always checks a non-zero split), and a run with 30 or more payment tries made at
    ///         least one more payment of its own (payActive always pays, so this holds on every seed).
    function afterInvariant() public view {
        assertGt(handler.paidTotal(), 0, "vacuous: no payment went through");
        if (handler.payTries() - setupTries >= 30) {
            assertGt(handler.pays(), setupPays, "vacuous: no payment went through in the run");
        }
    }
}
