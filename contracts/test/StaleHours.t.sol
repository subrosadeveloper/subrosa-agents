// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AgentFixture} from "./utils/AgentFixture.sol";
import {AgentRegistry} from "../src/AgentRegistry.sol";
import {Asset} from "../src/libraries/AgentTypes.sol";

/// @notice Stock prices are judged on the market's own clock: refused over the weekend whatever their age, and
///         stale inside the session after a short bound (not a flat 26 hours).
contract StaleHoursTest is AgentFixture {
    uint32 internal constant CLOSE_START = 5 days; //  Saturday 00:00 UTC (Friday 20:00 ET in summer time)
    uint32 internal constant CLOSE_END = 1 hours; //   Monday 01:00 UTC (Sunday 20:00 ET in winter time)
    uint256 internal constant MON = T0 - 15 hours; //  Monday 2026-11-09 00:00 UTC
    uint32 internal constant IN_SESSION_STALE = 12 hours;

    function setUp() public override {
        super.setUp(); // Tuesday 15:00 UTC
        vm.startPrank(safe);
        registry.queueStockSession(CLOSE_START, CLOSE_END);
        registry.queueAsset(
            address(nvda), Asset(true, false, true, true, 18, IN_SESSION_STALE, 1 days, address(nvdaFeed))
        );
        vm.stopPrank();
        vm.warp(block.timestamp + 1 days); // Wednesday 15:00 UTC
        registry.applyStockSession();
        registry.applyAsset(address(nvda));
        nvdaFeed.pushNow(200e8);
    }

    function test_session_change_is_timelocked_and_owner_only() public {
        vm.prank(attacker);
        vm.expectRevert();
        registry.queueStockSession(0, 0);
        vm.startPrank(safe);
        vm.expectRevert(AgentRegistry.BadSession.selector);
        registry.queueStockSession(7 days, 0);
        registry.queueStockSession(0, 0); // turning the window off also waits
        vm.stopPrank();
        vm.expectRevert(AgentRegistry.TooEarly.selector);
        registry.applyStockSession();
        assertEq(uint256(registry.stockCloseStart()), uint256(CLOSE_START), "window still on");
        vm.prank(safe);
        registry.cancelQueuedStockSession();
        vm.warp(block.timestamp + 1 days);
        vm.expectRevert(AgentRegistry.NotQueued.selector);
        registry.applyStockSession();
    }

    function test_friday_close_is_refused_over_the_weekend() public {
        vm.warp(MON + 4 days + 23 hours + 59 minutes); // Friday 23:59 UTC: last round of the week
        nvdaFeed.pushNow(210e8);
        assertEq(registry.priceUsd18(address(nvda)), 210e18, "in session");
        assertFalse(registry.stockMarketClosed(), "open on Friday night");

        vm.warp(MON + 5 days); // Saturday 00:00 UTC: one minute old, far inside maxStale
        assertTrue(registry.stockMarketClosed(), "closed");
        vm.expectRevert(AgentRegistry.MarketClosed.selector);
        registry.priceUsd18(address(nvda));
        vm.warp(MON + 6 days + 12 hours); // Sunday noon
        vm.expectRevert(AgentRegistry.MarketClosed.selector);
        registry.valueUsd6(address(nvda), 1e18);
        vm.warp(MON + 7 days + 1 hours - 1); // Monday 00:59:59 UTC
        vm.expectRevert(AgentRegistry.MarketClosed.selector);
        registry.priceUsd18(address(nvda));

        // the window ends, but Friday's round is still not a price: it is stale until the feed speaks again
        vm.warp(MON + 7 days + 1 hours);
        assertFalse(registry.stockMarketClosed(), "open");
        vm.expectRevert(AgentRegistry.Stale.selector);
        registry.priceUsd18(address(nvda));
        nvdaFeed.pushNow(205e8);
        assertEq(registry.priceUsd18(address(nvda)), 205e18, "first round of the new week");
        // the fixed 1 USD asset is priced all weekend
        vm.warp(MON + 12 days);
        assertEq(registry.priceUsd18(address(usdg)), 1e18, "USDG on a Saturday");
    }

    function test_stopped_feed_fails_inside_the_session() public {
        vm.warp(MON + 3 days + 14 hours); // Thursday 14:00 UTC
        nvdaFeed.pushNow(200e8);
        vm.warp(block.timestamp + IN_SESSION_STALE);
        assertEq(registry.priceUsd18(address(nvda)), 200e18, "at the bound");
        vm.warp(block.timestamp + 1); // Friday 02:00:01 UTC, market open, feed silent
        assertFalse(registry.stockMarketClosed(), "session is open");
        vm.expectRevert(AgentRegistry.Stale.selector);
        registry.priceUsd18(address(nvda));
    }

    function test_owner_withdraws_everything_while_market_is_closed() public {
        nvda.mint(address(vault), 3e18);
        vm.warp(MON + 5 days + 6 hours); // Saturday
        vm.startPrank(owner);
        vault.withdraw(address(nvda), owner, type(uint256).max);
        vault.withdraw(address(usdg), owner, type(uint256).max);
        vm.stopPrank();
        assertEq(nvda.balanceOf(owner), 3e18, "stock out on a Saturday");
        assertEq(usdg.balanceOf(address(vault)), 0, "everything out");
    }

    /// The vault's slippage floor comes only from the oracle, so a swap must wait for the market: a Friday close
    /// cannot set the floor on a Saturday, in either direction, and venue funding with stock waits too.
    function test_vault_swap_waits_for_the_market_to_open() public {
        nvda.mint(address(vault), 3e18);
        vm.prank(owner);
        vault.setVenueAccount(address(venue), ACCT);
        vm.warp(MON + 4 days + 23 hours + 59 minutes); // Friday 23:59 UTC
        nvdaFeed.pushNow(200e8);
        vm.prank(agent);
        vault.swap(address(adapter), address(usdg), address(nvda), 1_000e6, ""); // in session: fine

        vm.warp(MON + 5 days + 1); // Saturday, the round is two minutes old
        vm.startPrank(agent);
        vm.expectRevert(AgentRegistry.MarketClosed.selector);
        vault.swap(address(adapter), address(usdg), address(nvda), 1_000e6, "");
        vm.expectRevert(AgentRegistry.MarketClosed.selector);
        vault.swap(address(adapter), address(nvda), address(usdg), 1e18, "");
        vm.expectRevert(AgentRegistry.MarketClosed.selector);
        vault.fundVenue(address(venue), address(nvda), 1e18);
        vault.fundVenue(address(venue), address(usdg), 100e6); // dollars still move to the owner's venue account
        vm.stopPrank();

        // the owner is never held: everything out on the Saturday
        uint256 stock = nvda.balanceOf(address(vault));
        vm.startPrank(owner);
        vault.withdraw(address(nvda), owner, type(uint256).max);
        vault.withdraw(address(usdg), owner, type(uint256).max);
        vault.revoke();
        vm.stopPrank();
        assertEq(nvda.balanceOf(owner), stock, "stock out while closed");
        assertEq(usdg.balanceOf(address(vault)), 0, "dollars out while closed");

        // Monday, feed running again: the agent key (re-armed by the owner) trades
        usdg.mint(address(vault), 5_000e6);
        vm.warp(MON + 7 days + 2 hours);
        nvdaFeed.pushNow(200e8);
        vm.prank(owner);
        vault.setPolicy(_policy());
        vm.prank(agent);
        vault.swap(address(adapter), address(usdg), address(nvda), 1_000e6, "");
    }
}
