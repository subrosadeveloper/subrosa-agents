// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AgentFixture} from "./utils/AgentFixture.sol";
import {AgentRegistry} from "../src/AgentRegistry.sol";
import {Asset} from "../src/libraries/AgentTypes.sol";
import {MockPriceSource} from "../src/mocks/MockPriceSource.sol";
import {IPriceSource} from "../src/interfaces/IPriceSource.sol";
import {DecToken} from "./utils/DecToken.sol";
import {HyperCorePriceSource} from "../src/prices/HyperCorePriceSource.sol";
import {MockBboPrecompile} from "../src/mocks/MockBboPrecompile.sol";

/// @dev A source that answers zero instead of reverting: the registry must still refuse it.
contract ZeroSource is IPriceSource {
    function priceUsd18(address) external pure returns (uint256) {
        return 0;
    }
}

/// @dev A source that always answers the price it was given.
contract ConstSource is IPriceSource {
    uint256 public px;

    function set(uint256 p) external {
        px = p;
    }

    function priceUsd18(address) external view returns (uint256) {
        return px;
    }
}

/// @dev A source that returns 16 bytes instead of one word: the registry's decode must fail closed.
contract ShortSource {
    fallback() external {
        assembly {
            mstore(0, shl(128, 1))
            return(0, 16)
        }
    }
}

contract AgentRegistryTest is AgentFixture {
    function test_adding_power_waits() public {
        address a2 = address(0xADA);
        vm.prank(safe);
        registry.queueAdapter(a2);
        vm.expectRevert(AgentRegistry.TooEarly.selector);
        registry.applyAdapter(a2);
        vm.warp(block.timestamp + 1 days);
        registry.applyAdapter(a2); // anyone can apply once due
        assertTrue(registry.isAdapter(a2), "live");
    }

    function test_only_owner_queues() public {
        vm.prank(attacker);
        vm.expectRevert();
        registry.queueAdapter(attacker);
        vm.prank(attacker);
        vm.expectRevert();
        registry.removeAdapter(address(adapter));
    }

    function test_removal_cancels_pending() public {
        address a2 = address(0xADA);
        vm.startPrank(safe);
        registry.queueAdapter(a2);
        registry.removeAdapter(a2);
        vm.stopPrank();
        vm.warp(block.timestamp + 1 days);
        vm.expectRevert(AgentRegistry.NotQueued.selector);
        registry.applyAdapter(a2);
    }

    function test_asset_needs_source_unless_fixed() public {
        vm.prank(safe);
        vm.expectRevert(AgentRegistry.BadAsset.selector);
        registry.queueAsset(address(0xA55E7), Asset(true, false, 18, address(0)));
    }

    function test_delay_change_is_timelocked() public {
        vm.prank(safe);
        registry.queueDelay(2 days);
        vm.expectRevert(AgentRegistry.TooEarly.selector);
        registry.applyDelay();
        vm.warp(block.timestamp + 1 days);
        registry.applyDelay();
        assertEq(registry.delay(), 2 days, "delay");
        vm.prank(safe);
        vm.expectRevert(AgentRegistry.BadDelay.selector);
        registry.queueDelay(1 hours);
    }

    function test_prices_from_fixed_and_source() public view {
        assertEq(registry.priceUsd18(address(usdc)), 1e18, "USDC fixed");
        assertEq(registry.valueUsd6(address(usdc), 123e6), 123e6, "USDC value");
        assertEq(registry.priceUsd18(address(nvda)), 200e18, "NVDA");
        assertEq(registry.valueUsd6(address(nvda), 5e18), 1_000e6, "5 NVDA");
        assertEq(registry.amountForUsd6(address(tsla), 400e6), 1e18, "inverse");
    }

    function test_source_refusals_pass_through() public {
        nvdaFeed.pushNow(0);
        vm.expectRevert(MockPriceSource.BadPrice.selector);
        registry.priceUsd18(address(nvda));
        nvdaFeed.push(200e8, block.timestamp + 10);
        vm.expectRevert(MockPriceSource.Stale.selector);
        registry.priceUsd18(address(nvda));
        nvdaFeed.push(200e8, block.timestamp - 26 hours - 1);
        vm.expectRevert(MockPriceSource.Stale.selector);
        registry.valueUsd6(address(nvda), 1e18);
        nvdaFeed.push(200e8, block.timestamp - 26 hours);
        assertEq(registry.priceUsd18(address(nvda)), 200e18, "the last fresh second");
    }

    function test_zero_from_a_source_is_refused() public {
        address tok = address(new DecToken(18));
        ZeroSource z = new ZeroSource();
        vm.prank(safe);
        registry.queueAsset(tok, Asset(true, false, 18, address(z)));
        vm.warp(block.timestamp + 1 days);
        registry.applyAsset(tok);
        vm.expectRevert(AgentRegistry.BadPrice.selector);
        registry.priceUsd18(tok);
    }

    function test_delist_is_instant() public {
        vm.prank(safe);
        registry.delistAsset(address(nvda));
        vm.expectRevert(AgentRegistry.NotListed.selector);
        registry.priceUsd18(address(nvda));
    }

    function testFuzz_value_roundtrip(uint256 usd, uint256 px) public {
        usd = bound(usd, 1e6, 1e12);
        px = bound(px, 1e8, 1e13); // $1 .. $100k
        nvdaFeed.pushNow(int256(px));
        uint256 amt = registry.amountForUsd6(address(nvda), usd);
        uint256 back = registry.valueUsd6(address(nvda), amt);
        assertTrue(back <= usd && usd - back <= 1, "round down, within 1 micro-dollar");
    }

    function test_queued_changes_expire() public {
        address a2 = address(0xADA);
        address tok = address(new DecToken(6));
        vm.startPrank(safe);
        registry.queueAdapter(a2);
        registry.queueAsset(tok, Asset(true, true, 6, address(0)));
        registry.queueDelay(2 days);
        vm.stopPrank();
        uint256 eta = block.timestamp + 1 days;
        vm.warp(eta + registry.GRACE() + 1);
        vm.expectRevert(AgentRegistry.Expired.selector);
        registry.applyAdapter(a2);
        vm.expectRevert(AgentRegistry.Expired.selector);
        registry.applyAsset(tok);
        vm.expectRevert(AgentRegistry.Expired.selector);
        registry.applyDelay();
        assertFalse(registry.isAdapter(a2), "an expired adapter never goes live");
        // queued again, it works inside the window, up to the last second
        vm.prank(safe);
        registry.queueAdapter(a2);
        vm.warp(block.timestamp + 1 days + registry.GRACE());
        registry.applyAdapter(a2);
        assertTrue(registry.isAdapter(a2), "live");
    }

    function test_cancel_queued_asset_keeps_live_listing() public {
        Asset memory live = registry.asset(address(nvda));
        vm.prank(safe);
        registry.queueAsset(address(nvda), Asset(true, false, 18, address(tslaFeed)));
        vm.prank(attacker);
        vm.expectRevert();
        registry.cancelQueuedAsset(address(nvda));
        vm.prank(safe);
        registry.cancelQueuedAsset(address(nvda));
        vm.warp(block.timestamp + 1 days);
        nvdaFeed.pushNow(200e8);
        vm.expectRevert(AgentRegistry.NotQueued.selector);
        registry.applyAsset(address(nvda));
        Asset memory now_ = registry.asset(address(nvda));
        assertTrue(now_.listed, "still listed");
        assertEq(now_.source, live.source, "source unchanged");
        assertEq(registry.priceUsd18(address(nvda)), 200e18, "still priced");
        vm.prank(safe);
        vm.expectRevert(AgentRegistry.NotQueued.selector);
        registry.cancelQueuedAsset(address(nvda));
    }

    function test_cancel_queued_adapter() public {
        vm.startPrank(safe);
        registry.queueAdapter(address(adapter)); // re-queue of a live adapter
        registry.cancelQueuedAdapter(address(adapter));
        registry.queueAdapter(address(0x7E9));
        registry.cancelQueuedAdapter(address(0x7E9));
        vm.expectRevert(AgentRegistry.NotQueued.selector);
        registry.cancelQueuedAdapter(address(0x7E9));
        vm.stopPrank();
        assertTrue(registry.isAdapter(address(adapter)), "live adapter untouched");
        vm.warp(block.timestamp + 1 days);
        vm.expectRevert(AgentRegistry.NotQueued.selector);
        registry.applyAdapter(address(0x7E9));
        assertFalse(registry.isAdapter(address(0x7E9)), "cancelled adapter never goes live");
    }

    function test_contradictory_asset_config_reverts() public {
        DecToken d = new DecToken(18);
        address tok = address(d);
        vm.startPrank(safe);
        // fixed 1 USD with a source
        vm.expectRevert(AgentRegistry.BadAsset.selector);
        registry.queueAsset(tok, Asset(true, true, 6, address(nvdaFeed)));
        // priced without a source
        vm.expectRevert(AgentRegistry.BadAsset.selector);
        registry.queueAsset(tok, Asset(true, false, 18, address(0)));
        // the plain forms still pass
        registry.queueAsset(tok, Asset(true, false, 18, address(nvdaFeed)));
        d.setDecimals(6);
        registry.queueAsset(tok, Asset(true, true, 6, address(0)));
        vm.stopPrank();
    }

    function test_listed_decimals_must_be_the_tokens() public {
        DecToken d = new DecToken(6);
        vm.startPrank(safe);
        vm.expectRevert(AgentRegistry.BadDecimals.selector);
        registry.queueAsset(address(d), Asset(true, true, 18, address(0))); // 6-decimal token listed as 18
        vm.expectRevert(AgentRegistry.BadDecimals.selector);
        registry.queueAsset(address(0xA55E7), Asset(true, true, 6, address(0))); // no code, no decimals()
        registry.queueAsset(address(d), Asset(true, true, 6, address(0)));
        vm.stopPrank();
    }

    // ── review r1 (P-A-02, P-D-02): kill tests for the early-apply and dust round-down mutants ──

    /// Re-pointing a listed asset at a new source waits out the delay: apply at once and at eta-1 are refused and the
    /// old source still prices; the new one prices only from eta.
    function test_source_swap_waits_out_the_timelock() public {
        ConstSource c = new ConstSource();
        c.set(123e18);
        vm.prank(safe);
        registry.queueAsset(address(nvda), Asset(true, false, 18, address(c)));
        vm.expectRevert(AgentRegistry.TooEarly.selector);
        registry.applyAsset(address(nvda));
        vm.warp(block.timestamp + registry.delay() - 1);
        vm.expectRevert(AgentRegistry.TooEarly.selector);
        registry.applyAsset(address(nvda));
        assertEq(registry.priceUsd18(address(nvda)), 200e18, "old source until eta");
        vm.warp(block.timestamp + 1);
        registry.applyAsset(address(nvda));
        assertEq(registry.priceUsd18(address(nvda)), 123e18, "new source from eta");
    }

    /// Value rounds up: one base unit of a priced asset is worth one micro-dollar against the caps, never zero.
    function test_dust_is_valued_at_one_unit_not_zero() public view {
        assertEq(registry.valueUsd6(address(nvda), 1), 1, "dust is one unit");
        assertEq(registry.valueUsd6(address(nvda), 0), 0, "zero is zero");
        assertEq(registry.valueUsd6(address(nvda), 1e18 + 1), 200e6 + 1, "a remainder rounds up");
    }

    /// Splitting a trade never values it lower than the whole (attack: dodge the day cap with many small trades).
    function testFuzz_split_never_undercounts(uint256 a, uint256 b) public view {
        a = bound(a, 1, 1e24);
        b = bound(b, 1, 1e24);
        assertTrue(
            registry.valueUsd6(address(nvda), a) + registry.valueUsd6(address(nvda), b)
                >= registry.valueUsd6(address(nvda), a + b)
        );
        assertTrue(
            registry.valueUsd6(address(usdc), a) + registry.valueUsd6(address(usdc), b)
                >= registry.valueUsd6(address(usdc), a + b)
        );
    }

    function testFuzz_value_roundtrip_fixed(uint256 usd) public view {
        usd = bound(usd, 0, type(uint64).max);
        assertEq(registry.valueUsd6(address(usdc), registry.amountForUsd6(address(usdc), usd)), usd, "USDC exact");
    }

    /// A source with no code or with short return data fails closed (reverts), never prices at zero.
    function test_source_with_no_code_or_short_data_fails_closed() public {
        address[2] memory srcs = [address(0xE0A), address(new ShortSource())];
        for (uint256 i; i < 2; i++) {
            address t = address(new DecToken(18));
            vm.prank(safe);
            registry.queueAsset(t, Asset(true, false, 18, srcs[i]));
            vm.warp(block.timestamp + registry.delay());
            registry.applyAsset(t);
            vm.expectRevert();
            registry.priceUsd18(t);
            vm.expectRevert();
            registry.valueUsd6(t, 1e18);
        }
    }

    // ───────────────────────────── venues (B:86-87) ─────────────────────────────

    function test_venue_addition_waits_and_removal_is_instant() public {
        address v = address(0xF00D);
        vm.prank(attacker);
        vm.expectRevert();
        registry.queueVenue(v);
        vm.prank(safe);
        registry.queueVenue(v);
        vm.expectRevert(AgentRegistry.TooEarly.selector);
        registry.applyVenue(v);
        vm.warp(block.timestamp + 1 days);
        registry.applyVenue(v);
        assertTrue(registry.isVenue(v), "listed after delay");
        vm.prank(safe);
        registry.queueVenue(v); // a queued re-listing ...
        vm.prank(safe);
        registry.removeVenue(v); // ... dies with an instant removal
        assertFalse(registry.isVenue(v), "removed at once");
        assertEq(registry.pendingVenue(v), 0, "pending cancelled");
        vm.warp(block.timestamp + 1 days);
        vm.expectRevert(AgentRegistry.NotQueued.selector);
        registry.applyVenue(v);
    }

    function test_cancel_queued_venue() public {
        address v = address(0xF00D);
        vm.prank(safe);
        registry.queueVenue(v);
        vm.prank(safe);
        registry.cancelQueuedVenue(v);
        vm.warp(block.timestamp + 1 days);
        vm.expectRevert(AgentRegistry.NotQueued.selector);
        registry.applyVenue(v);
    }

    // ───────────────────────────── HyperCore precompile vs Pyth fallback (B:88-91) ─────────────────────────────

    function _hcSource(MockBboPrecompile bbo, MockPriceSource pyth) internal returns (HyperCorePriceSource) {
        address[] memory toks = new address[](1);
        toks[0] = address(nvda);
        HyperCorePriceSource.Book[] memory books = new HyperCorePriceSource.Book[](1);
        books[0] = HyperCorePriceSource.Book(true, 7, 6, 50); // 0.5% spread guard, 6-decimal prices
        return new HyperCorePriceSource(address(bbo), pyth, toks, books);
    }

    function test_precompile_preferred_and_pyth_fallback_selected_per_asset() public {
        MockBboPrecompile bbo = new MockBboPrecompile();
        bbo.set(7, 199_900000, 200_100000); // mid $200
        MockPriceSource pyth = new MockPriceSource("TSLA / USD (Pyth)", 26 hours);
        pyth.pushNow(400e8);
        HyperCorePriceSource src = _hcSource(bbo, pyth);
        assertTrue(src.usesPrecompile(address(nvda)), "nvda on its HyperCore book");
        assertFalse(src.usesPrecompile(address(tsla)), "tsla falls back to Pyth");
        assertEq(src.priceUsd18(address(nvda)), 200e18, "BBO mid");
        assertEq(src.priceUsd18(address(tsla)), 400e18, "Pyth");

        vm.startPrank(safe);
        registry.queueAsset(address(nvda), Asset(true, false, 18, address(src)));
        registry.queueAsset(address(tsla), Asset(true, false, 18, address(src)));
        vm.stopPrank();
        vm.warp(block.timestamp + 1 days);
        registry.applyAsset(address(nvda));
        registry.applyAsset(address(tsla));
        pyth.pushNow(400e8);
        assertEq(registry.priceUsd18(address(nvda)), 200e18, "registry reads the precompile");
        assertEq(registry.priceUsd18(address(tsla)), 400e18, "registry reads Pyth");

        // a stale Pyth price is refused; it never borrows the precompile, and vice versa
        vm.warp(block.timestamp + 26 hours + 1);
        vm.expectRevert(MockPriceSource.Stale.selector);
        registry.priceUsd18(address(tsla));
        assertEq(registry.priceUsd18(address(nvda)), 200e18, "precompile path unaffected");
    }

    function test_precompile_spread_guard_and_bad_reads_fail_closed() public {
        MockBboPrecompile bbo = new MockBboPrecompile();
        HyperCorePriceSource src = _hcSource(bbo, MockPriceSource(address(0)));
        vm.expectRevert(HyperCorePriceSource.BadPrice.selector); // empty book
        src.priceUsd18(address(nvda));
        bbo.set(7, 200_000000, 199_000000); // crossed
        vm.expectRevert(HyperCorePriceSource.BadPrice.selector);
        src.priceUsd18(address(nvda));
        bbo.set(7, 199_500000, 200_500000); // spread exactly 0.5% of mid: allowed
        assertEq(src.priceUsd18(address(nvda)), 200e18);
        bbo.set(7, 199_499999, 200_500000); // a hair wider: refused
        vm.expectRevert(HyperCorePriceSource.WideSpread.selector);
        src.priceUsd18(address(nvda));
        vm.expectRevert(HyperCorePriceSource.UnknownToken.selector); // no fallback wired
        src.priceUsd18(address(tsla));
        HyperCorePriceSource dead = _hcSource(MockBboPrecompile(address(0xdead)), MockPriceSource(address(0)));
        vm.expectRevert(HyperCorePriceSource.BadRead.selector); // precompile not live: no code, empty return
        dead.priceUsd18(address(nvda));
    }
}
