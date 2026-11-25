// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AgentFixture} from "./utils/AgentFixture.sol";
import {AgentRegistry} from "../src/AgentRegistry.sol";
import {Asset} from "../src/libraries/AgentTypes.sol";
import {MockAggregator} from "../src/mocks/MockAggregator.sol";
import {MockStock} from "../src/mocks/MockStock.sol";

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

    function test_asset_needs_feed_unless_fixed() public {
        vm.prank(safe);
        vm.expectRevert(AgentRegistry.BadAsset.selector);
        registry.queueAsset(address(0xA55E7), Asset(true, false, true, true, 18, 0, 0, address(0)));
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

    function test_prices_and_multiplier_handling() public {
        assertEq(registry.priceUsd18(address(usdg)), 1e18, "USDG fixed");
        assertEq(registry.valueUsd6(address(usdg), 123e6), 123e6, "USDG value");
        assertEq(registry.priceUsd18(address(nvda)), 200e18, "NVDA");
        assertEq(registry.valueUsd6(address(nvda), 5e18), 1_000e6, "5 NVDA");
        // embedded feed: multiplier on the token changes nothing
        nvda.setMultiplier(2e18);
        assertEq(registry.priceUsd18(address(nvda)), 200e18, "embedded feed ignores token multiplier");
        // non-embedded feed: price per raw token scales with the multiplier
        tsla.setMultiplier(15e17);
        assertEq(registry.priceUsd18(address(tsla)), 600e18, "TSLA x1.5");
        assertEq(registry.amountForUsd6(address(tsla), 600e6), 1e18, "inverse");
    }

    function test_bad_and_future_prices() public {
        nvdaFeed.pushNow(0);
        vm.expectRevert(AgentRegistry.BadPrice.selector);
        registry.priceUsd18(address(nvda));
        nvdaFeed.push(200e8, block.timestamp + 10);
        vm.expectRevert(AgentRegistry.Stale.selector);
        registry.priceUsd18(address(nvda));
    }

    function test_corporate_action_window_edges() public {
        uint256 at = block.timestamp + 3 days;
        nvda.schedule(2e18, at);
        registry.priceUsd18(address(nvda)); // 3 days out: fine (guard is 1 day)
        vm.warp(at - 1 days - 1);
        nvdaFeed.pushNow(200e8);
        registry.priceUsd18(address(nvda));
        vm.warp(at - 1 days);
        nvdaFeed.pushNow(200e8);
        vm.expectRevert(AgentRegistry.CorporateAction.selector);
        registry.priceUsd18(address(nvda));
        vm.warp(at + 1 days + 1);
        nvdaFeed.pushNow(200e8);
        registry.priceUsd18(address(nvda)); // past the window
    }

    /// RC2 (r1-registry-01): the real token reports uiMultiplier == newUIMultiplier once effectiveAt has passed;
    /// the guard must still hold for the whole [at, at + actionGuard] half of the window.
    function test_corporate_action_guard_holds_after_effective_time() public {
        uint256 at = block.timestamp + 3 days;
        nvda.schedule(2e18, at);
        vm.warp(at + 1 hours);
        nvdaFeed.pushNow(200e8); // a round published after the change, so only the window can refuse
        assertEq(nvda.uiMultiplier(), nvda.newUIMultiplier(), "double is not time-aware");
        vm.expectRevert(AgentRegistry.CorporateAction.selector);
        registry.priceUsd18(address(nvda));
        vm.warp(at + 1 days);
        nvdaFeed.pushNow(200e8);
        vm.expectRevert(AgentRegistry.CorporateAction.selector);
        registry.priceUsd18(address(nvda)); // the last second of the window
        vm.warp(at + 1 days + 1);
        nvdaFeed.pushNow(200e8);
        assertEq(registry.priceUsd18(address(nvda)), 200e18, "past the window");
    }

    /// RC2: after the change, a feed round published before it still carries the old multiplier. Refuse it.
    function test_corporate_action_refuses_feed_round_from_before_the_change() public {
        uint256 at = block.timestamp + 3 days;
        nvda.schedule(2e18, at);
        vm.warp(at + 1 days + 10);
        nvdaFeed.push(200e8, at - 1); // last round predates the change (inside maxStale of 26 h)
        vm.expectRevert(AgentRegistry.CorporateAction.selector);
        registry.priceUsd18(address(nvda));
        nvdaFeed.pushNow(400e8); // first round after the change: priced again
        assertEq(registry.priceUsd18(address(nvda)), 400e18, "fresh post-change round");
    }

    /// RC2: a stock listing without a guard window would price straight through a split.
    function test_stock_listing_requires_action_guard() public {
        MockStock s = new MockStock("X");
        MockAggregator f = new MockAggregator("X / USD");
        vm.prank(safe);
        vm.expectRevert(AgentRegistry.BadAsset.selector);
        registry.queueAsset(address(s), Asset(true, false, true, true, 18, 26 hours, 0, address(f)));
        vm.prank(safe);
        registry.queueAsset(address(s), Asset(true, false, true, true, 18, 26 hours, 1 hours, address(f)));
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
        address v2 = address(0x7E9);
        address tok = address(0xA55E7);
        vm.startPrank(safe);
        registry.queueAdapter(a2);
        registry.queueVenue(v2);
        registry.queueAsset(tok, Asset(true, true, false, false, 6, 0, 0, address(0)));
        registry.queueDelay(2 days);
        vm.stopPrank();
        uint256 eta = block.timestamp + 1 days;
        vm.warp(eta + registry.GRACE() + 1);
        vm.expectRevert(AgentRegistry.Expired.selector);
        registry.applyAdapter(a2);
        vm.expectRevert(AgentRegistry.Expired.selector);
        registry.applyVenue(v2);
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
        registry.queueAsset(address(nvda), Asset(true, false, true, true, 18, 1 hours, 2 days, address(tslaFeed)));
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
        assertEq(now_.feed, live.feed, "feed unchanged");
        assertEq(uint256(now_.maxStale), uint256(live.maxStale), "maxStale unchanged");
        assertEq(registry.priceUsd18(address(nvda)), 200e18, "still priced");
        vm.prank(safe);
        vm.expectRevert(AgentRegistry.NotQueued.selector);
        registry.cancelQueuedAsset(address(nvda));
    }

    function test_cancel_queued_adapter_and_venue() public {
        vm.startPrank(safe);
        registry.queueAdapter(address(adapter)); // re-queue of a live adapter
        registry.cancelQueuedAdapter(address(adapter));
        registry.queueVenue(address(0x7E9));
        registry.cancelQueuedVenue(address(0x7E9));
        vm.expectRevert(AgentRegistry.NotQueued.selector);
        registry.cancelQueuedVenue(address(0x7E9));
        vm.stopPrank();
        assertTrue(registry.isAdapter(address(adapter)), "live adapter untouched");
        vm.warp(block.timestamp + 1 days);
        vm.expectRevert(AgentRegistry.NotQueued.selector);
        registry.applyVenue(address(0x7E9));
    }

    function test_contradictory_asset_config_reverts() public {
        address tok = address(0xA55E7);
        vm.startPrank(safe);
        // fixed 1 USD and a stock: would skip the corporate-action guard
        vm.expectRevert(AgentRegistry.BadAsset.selector);
        registry.queueAsset(tok, Asset(true, true, true, false, 18, 0, 1 days, address(0)));
        // fixed 1 USD with a feed or a staleness bound
        vm.expectRevert(AgentRegistry.BadAsset.selector);
        registry.queueAsset(tok, Asset(true, true, false, false, 6, 0, 0, address(nvdaFeed)));
        vm.expectRevert(AgentRegistry.BadAsset.selector);
        registry.queueAsset(tok, Asset(true, true, false, false, 6, 1 hours, 0, address(0)));
        // multiplier or guard fields on something that is not a stock
        vm.expectRevert(AgentRegistry.BadAsset.selector);
        registry.queueAsset(tok, Asset(true, false, false, true, 18, 1 hours, 0, address(nvdaFeed)));
        vm.expectRevert(AgentRegistry.BadAsset.selector);
        registry.queueAsset(tok, Asset(true, false, false, false, 18, 1 hours, 1 days, address(nvdaFeed)));
        // the plain forms still pass
        registry.queueAsset(tok, Asset(true, false, false, false, 18, 1 hours, 0, address(nvdaFeed)));
        registry.queueAsset(tok, Asset(true, true, false, false, 6, 0, 0, address(0)));
        vm.stopPrank();
    }
}
