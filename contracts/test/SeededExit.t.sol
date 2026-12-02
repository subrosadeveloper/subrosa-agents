// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AgentFixture} from "./utils/AgentFixture.sol";
import {AgentVault} from "../src/AgentVault.sol";
import {SubscriptionRouter} from "../src/SubscriptionRouter.sol";
import {IERC20} from "../src/interfaces/IERC20.sol";

/// @notice The way back out for anything the team seeds (crypto-launch-economics section 4, PROGRESS 459).
///         W1 seeds no pool (D64); what the team can put in is (a) its own vault, funded like any user's, and
///         (b) a stray transfer or test payment that lands on the SubscriptionRouter. For each: seed in, normal use,
///         every power the brand Safe has pulled at once (the "stop"), then the exit, with amounts in and out and
///         the time it took. Exit is never gated: no warp between the stop and the exit, no Safe, no agent, no
///         registry, no price source involved. Any gate added to `withdraw`, `withdrawEth`, `withdrawBySig` or
///         `rescue` fails one of these tests.
contract SeededExitTest is AgentFixture {
    address internal team; // the team's own wallet: here the fixture's owner key, a vault owner like any user
    address internal teamSink = address(0x7EA5);

    function setUp() public override {
        super.setUp();
        team = owner;
    }

    /// @dev The brand Safe pulls every power it has, instantly: delist each asset, drop the adapter and the venue.
    ///      Then the price feed goes stale and the agent key runs out. None of it may touch the exit.
    function _stopEverything() internal {
        vm.startPrank(safe);
        registry.delistAsset(address(usdc));
        registry.delistAsset(address(nvda));
        registry.delistAsset(address(tsla));
        registry.removeAdapter(address(adapter));
        registry.removeVenue(address(venue));
        vm.stopPrank();
        vm.warp(block.timestamp + 31 days); // agent key past agentUntil, every feed past its 26 h bound
        assertFalse(vault.agentLive(), "agent still live after the stop");
    }

    function test_seededVault_ownerExit_afterEverythingStopped() public {
        uint256 seedUsdc = usdc.balanceOf(address(vault)); // 20,000 USDC seeded by the fixture
        assertEq(seedUsdc, 20_000e6, "seed in");
        vm.deal(address(vault), 1 ether); // HYPE forced in (pre-open send or selfdestruct)

        // normal use: the agent moves part of the seed into a listed token
        vm.prank(agent);
        uint256 gotNvda = vault.swap(address(adapter), address(usdc), address(nvda), 1_000e6, "");
        assertGt(gotNvda, 0, "agent trade");

        _stopEverything();
        uint256 tStop = block.timestamp;

        uint256 usdcIn = usdc.balanceOf(address(vault));
        uint256 nvdaIn = nvda.balanceOf(address(vault));
        vm.startPrank(team);
        vault.withdraw(address(usdc), teamSink, type(uint256).max);
        vault.withdraw(address(nvda), teamSink, type(uint256).max);
        vault.withdrawEth(teamSink, type(uint256).max);
        vm.stopPrank();

        assertEq(block.timestamp - tStop, 0, "exit waited on a delay");
        assertEq(usdc.balanceOf(teamSink), usdcIn, "USDC out != in");
        assertEq(usdcIn, seedUsdc - 1_000e6, "USDC accounting");
        assertEq(nvda.balanceOf(teamSink), nvdaIn, "NVDA out != in");
        assertEq(nvdaIn, gotNvda, "NVDA accounting");
        assertEq(teamSink.balance, 1 ether, "HYPE out != in");
        assertEq(usdc.balanceOf(address(vault)), 0, "USDC left in vault");
        assertEq(nvda.balanceOf(address(vault)), 0, "NVDA left in vault");
        assertEq(address(vault).balance, 0, "HYPE left in vault");
    }

    function test_seededVault_relayedExit_bySig_afterEverythingStopped() public {
        _stopEverything();
        uint256 seed = usdc.balanceOf(address(vault));
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 sh = keccak256(
            abi.encode(
                factory.WITHDRAW_TYPEHASH(),
                address(vault),
                address(usdc),
                teamSink,
                type(uint256).max,
                factory.nonces(team),
                deadline
            )
        );
        bytes memory sig = _sig(ownerPk, factory.digest(sh));
        vm.prank(relayer); // any relayer may carry it; the team holds no gas on Elysium
        factory.withdrawBySig(address(vault), address(usdc), teamSink, type(uint256).max, deadline, sig);
        assertEq(usdc.balanceOf(teamSink), seed, "relayed exit out != in");
        assertEq(usdc.balanceOf(address(vault)), 0, "USDC left in vault");
    }

    function test_seededVault_exit_noOtherKeyCanTakeIt() public {
        _stopEverything();
        address[3] memory others = [safe, agent, attacker];
        for (uint256 i; i < others.length; i++) {
            vm.prank(others[i]);
            vm.expectRevert(AgentVault.NotOwner.selector);
            vault.withdraw(address(usdc), others[i], 1);
        }
        vm.prank(team);
        vault.withdraw(address(usdc), teamSink, type(uint256).max);
        assertEq(usdc.balanceOf(teamSink), 20_000e6, "owner exit after refusals");
    }

    function test_strayOnRouter_rescuedInFull_sameBlock() public {
        SubscriptionRouter router = new SubscriptionRouter(
            safe, IERC20(address(usdc)), address(0x0951), address(0x7EA5), address(0x9E25), address(0xB025)
        );
        usdc.mint(address(router), 123_456_789); // a team test transfer or a donation: 123.456789 USDC
        uint256 tIn = block.timestamp;
        vm.prank(safe);
        uint256 out = router.rescue(address(usdc), address(0x5EED));
        assertEq(out, 123_456_789, "rescue amount");
        assertEq(usdc.balanceOf(address(0x5EED)), 123_456_789, "rescue out != in");
        assertEq(usdc.balanceOf(address(router)), 0, "router kept a balance");
        assertEq(block.timestamp - tIn, 0, "rescue waited on a delay");
    }
}
