// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AgentFixture} from "./utils/AgentFixture.sol";
import {AgentRegistry} from "../src/AgentRegistry.sol";

/// @dev Chainlink-style sequencer uptime feed: answer 0 = up, 1 = down; startedAt = when the status began
contract MockUptimeFeed {
    int256 public status;
    uint256 public since;

    function set(int256 s, uint256 at) external {
        (status, since) = (s, at);
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, status, since, since, 1);
    }
}

contract SequencerTest is AgentFixture {
    MockUptimeFeed internal uptime;
    uint32 internal constant GRACE = 1 hours;

    function setUp() public override {
        super.setUp();
        uptime = new MockUptimeFeed();
        uptime.set(0, block.timestamp - 30 days);
    }

    function _arm() internal {
        vm.prank(safe);
        registry.queueSequencerFeed(address(uptime), GRACE);
        vm.warp(block.timestamp + 1 days);
        registry.applySequencerFeed();
        nvdaFeed.pushNow(200e8);
    }

    function test_sequencer_feed_is_timelocked_and_owner_only() public {
        vm.prank(attacker);
        vm.expectRevert();
        registry.queueSequencerFeed(address(uptime), GRACE);
        vm.startPrank(safe);
        vm.expectRevert(AgentRegistry.BadSequencer.selector);
        registry.queueSequencerFeed(address(uptime), 1 days + 1);
        vm.expectRevert(AgentRegistry.BadSequencer.selector);
        registry.queueSequencerFeed(address(0), GRACE);
        registry.queueSequencerFeed(address(uptime), GRACE);
        vm.stopPrank();
        vm.expectRevert(AgentRegistry.TooEarly.selector);
        registry.applySequencerFeed();
        assertEq(registry.sequencerFeed(), address(0), "off until applied");
        vm.prank(safe);
        registry.cancelQueuedSequencerFeed();
        vm.warp(block.timestamp + 1 days);
        vm.expectRevert(AgentRegistry.NotQueued.selector);
        registry.applySequencerFeed();
    }

    function test_prices_wait_out_a_sequencer_restart() public {
        _arm();
        assertEq(registry.priceUsd18(address(nvda)), 200e18, "sequencer up: priced");

        uptime.set(1, block.timestamp); // down
        vm.expectRevert(AgentRegistry.SequencerDown.selector);
        registry.priceUsd18(address(nvda));
        vm.prank(agent);
        vm.expectRevert(AgentRegistry.SequencerDown.selector);
        vault.swap(address(adapter), address(usdg), address(nvda), 1_000e6, "");
        assertEq(registry.priceUsd18(address(usdg)), 1e18, "the fixed 1 USD asset is not a feed price");

        vm.warp(block.timestamp + 20 minutes);
        uptime.set(0, block.timestamp); // back up: the grace window starts
        nvdaFeed.pushNow(200e8);
        vm.expectRevert(AgentRegistry.SequencerGrace.selector);
        registry.priceUsd18(address(nvda));
        vm.warp(block.timestamp + GRACE);
        vm.expectRevert(AgentRegistry.SequencerGrace.selector);
        registry.valueUsd6(address(nvda), 1e18);
        vm.warp(block.timestamp + 1);
        assertEq(registry.priceUsd18(address(nvda)), 200e18, "priced again after the grace window");
        vm.prank(agent);
        vault.swap(address(adapter), address(usdg), address(nvda), 1_000e6, "");
    }

    function test_owner_withdraws_everything_while_sequencer_is_down() public {
        _arm();
        nvda.mint(address(vault), 2e18);
        uptime.set(1, block.timestamp);
        vm.warp(block.timestamp + 3 days); // down for days, every feed stale
        vm.startPrank(owner);
        vault.withdraw(address(nvda), owner, type(uint256).max);
        vault.withdraw(address(usdg), owner, type(uint256).max);
        vault.revoke();
        vm.stopPrank();
        assertEq(nvda.balanceOf(owner), 2e18, "stock out");
        assertEq(usdg.balanceOf(address(vault)), 0, "everything out");
    }

    function test_dust_is_valued_at_one_unit_not_zero() public view {
        // 1 wei of a 200 USD stock is far below one millionth of a dollar
        assertEq(registry.valueUsd6(address(nvda), 1), 1, "dust rounds up to one unit");
        assertEq(registry.valueUsd6(address(nvda), 0), 0, "nothing is worth nothing");
        assertEq(registry.valueUsd6(address(nvda), 1e18), 200e6, "exact values are unchanged");
        assertEq(registry.valueUsd6(address(nvda), 1e18 + 1), 200e6 + 1, "a remainder rounds up");
        assertEq(registry.valueUsd6(address(usdg), 1), 1, "USDG is exact");
    }
}
