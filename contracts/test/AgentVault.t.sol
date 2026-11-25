// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AgentFixture} from "./utils/AgentFixture.sol";
import {AgentVault} from "../src/AgentVault.sol";
import {AgentVaultFactory} from "../src/AgentVaultFactory.sol";
import {AgentRegistry} from "../src/AgentRegistry.sol";
import {Policy, Asset} from "../src/libraries/AgentTypes.sol";
import {IERC20} from "../src/interfaces/IERC20.sol";
import {MockSwapAdapter} from "../src/mocks/MockSwapAdapter.sol";

contract AgentVaultTest is AgentFixture {
    // ───────────────────────────── factory ─────────────────────────────

    function test_address_is_predictable_before_open() public {
        bytes32 salt = keccak256("strategy-2");
        address predicted = factory.vaultOf(owner, salt);
        assertEq(predicted.code.length, 0, "not yet deployed");
        usdg.mint(predicted, 1e6); // counterfactual funding
        vm.prank(owner);
        address v = factory.open(salt, _policy());
        assertEq(v, predicted, "address");
        assertEq(usdg.balanceOf(v), 1e6, "pre-funded balance kept");
        assertEq(AgentVault(v).owner(), owner, "owner");
    }

    function test_same_salt_different_owner_different_vault() public view {
        assertTrue(factory.vaultOf(owner, SALT) != factory.vaultOf(attacker, SALT), "owner-bound address");
        assertEq(factory.vaultOf(owner, SALT), address(vault), "fixture vault");
    }

    function test_cannot_open_twice_or_reinit() public {
        Policy memory p = _policy();
        vm.prank(owner);
        vm.expectRevert();
        factory.open(SALT, p);
        vm.prank(attacker);
        vm.expectRevert(AgentVault.AlreadyInit.selector);
        vault.init(attacker, registry, p);
        AgentVault impl = AgentVault(factory.implementation());
        vm.expectRevert(AgentVault.AlreadyInit.selector);
        impl.init(attacker, registry, p);
    }

    function test_openBySig_gasless_and_no_replay() public {
        bytes32 salt = keccak256("relayed");
        Policy memory p = _policy();
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 sh = keccak256(
            abi.encode(factory.OPEN_TYPEHASH(), owner, salt, factory.policyHash(p), factory.nonces(owner), deadline)
        );
        bytes memory sig = _sig(ownerPk, factory.digest(sh));
        vm.prank(relayer);
        address v = factory.openBySig(owner, salt, p, deadline, sig);
        assertEq(AgentVault(v).owner(), owner, "owner is signer, not relayer");
        vm.prank(relayer);
        vm.expectRevert();
        factory.openBySig(owner, salt, p, deadline, sig);
    }

    function test_openBySig_rejects_tampered_policy() public {
        bytes32 salt = keccak256("tamper");
        Policy memory p = _policy();
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 sh = keccak256(
            abi.encode(factory.OPEN_TYPEHASH(), owner, salt, factory.policyHash(p), factory.nonces(owner), deadline)
        );
        bytes memory sig = _sig(ownerPk, factory.digest(sh));
        p.dayCapUsd6 = 1_000_000e6; // relayer inflates the cap
        p.maxTradeUsd6 = 1_000_000e6;
        vm.prank(relayer);
        vm.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.openBySig(owner, salt, p, deadline, sig);
    }

    // ───────────────────────────── agent swaps ─────────────────────────────

    function test_agent_swaps_within_policy() public {
        vm.prank(agent);
        uint256 got = vault.swap(address(adapter), address(usdg), address(nvda), 1_000e6, "");
        assertEq(got, 5e18, "1000 USDG -> 5 NVDA at $200");
        assertEq(usdg.balanceOf(address(vault)), 19_000e6, "spent");
        assertEq(usdg.allowance(address(vault), address(adapter)), 0, "approval reset");
        assertEq(vault.headroomUsd6(), 9_000e6, "headroom");
    }

    function test_round_trip_back_to_usdg() public {
        vm.prank(agent);
        vault.swap(address(adapter), address(usdg), address(nvda), 1_000e6, "");
        vm.prank(agent);
        uint256 back = vault.swap(address(adapter), address(nvda), address(usdg), 5e18, "");
        assertEq(back, 1_000e6, "back to USDG");
        assertEq(vault.headroomUsd6(), 8_000e6, "both legs count");
    }

    function test_slippage_floor_is_oracle_based() public {
        adapter.setMode(MockSwapAdapter.Mode.Underpay);
        vm.prank(agent);
        vm.expectRevert(AgentVault.Slippage.selector);
        vault.swap(address(adapter), address(usdg), address(nvda), 1_000e6, "");
        // a quote 1% worse passes, 1.01% worse fails (slippage 100 bps)
        adapter.setMode(MockSwapAdapter.Mode.Honest);
        adapter.setRate(address(usdg), address(nvda), 495e25); // exactly -1%
        vm.prank(agent);
        vault.swap(address(adapter), address(usdg), address(nvda), 1_000e6, "");
        adapter.setRate(address(usdg), address(nvda), 4949e24); // -1.02%
        vm.prank(agent);
        vm.expectRevert(AgentVault.Slippage.selector);
        vault.swap(address(adapter), address(usdg), address(nvda), 1_000e6, "");
    }

    function test_oracle_moves_floor_not_agent() public {
        nvdaFeed.pushNow(100e8); // NVDA halves on the oracle; the old 5e27 adapter rate now underpays 2x
        vm.prank(agent);
        vm.expectRevert(AgentVault.Slippage.selector);
        vault.swap(address(adapter), address(usdg), address(nvda), 1_000e6, "");
    }

    function test_partial_pull_is_fine_but_counted_on_actual() public {
        adapter.setMode(MockSwapAdapter.Mode.PullLess);
        vm.prank(agent);
        vm.expectRevert(AgentVault.Slippage.selector); // got half the minOut for the declared input
        vault.swap(address(adapter), address(usdg), address(nvda), 1_000e6, "");
    }

    function test_trade_and_day_caps() public {
        vm.prank(agent);
        vm.expectRevert(AgentVault.TradeTooLarge.selector);
        vault.swap(address(adapter), address(usdg), address(nvda), 5_001e6, "");
        vm.prank(agent);
        vault.swap(address(adapter), address(usdg), address(nvda), 5_000e6, "");
        vm.prank(agent);
        vault.swap(address(adapter), address(usdg), address(nvda), 5_000e6, "");
        vm.prank(agent);
        vm.expectRevert(AgentVault.DayCapHit.selector);
        vault.swap(address(adapter), address(usdg), address(nvda), 1e6, "");
        // the cap is a rolling one: the spend leaves the window 24 to 27 hours later
        vm.warp(block.timestamp + 27 hours);
        nvdaFeed.pushNow(200e8);
        vm.prank(agent);
        vault.swap(address(adapter), address(usdg), address(nvda), 1_000e6, "");
    }

    function test_only_live_agent() public {
        vm.prank(attacker);
        vm.expectRevert(AgentVault.NotAgent.selector);
        vault.swap(address(adapter), address(usdg), address(nvda), 1e6, "");
        vm.prank(owner); // the owner is not the agent either
        vm.expectRevert(AgentVault.NotAgent.selector);
        vault.swap(address(adapter), address(usdg), address(nvda), 1e6, "");
        vm.warp(block.timestamp + 31 days);
        nvdaFeed.pushNow(200e8);
        vm.prank(agent);
        vm.expectRevert(AgentVault.AgentExpired.selector);
        vault.swap(address(adapter), address(usdg), address(nvda), 1e6, "");
    }

    function test_unlisted_adapter_or_token() public {
        MockSwapAdapter rogue = new MockSwapAdapter();
        vm.prank(agent);
        vm.expectRevert(AgentVault.NotAdapter.selector);
        vault.swap(address(rogue), address(usdg), address(nvda), 1e6, "");
        vm.prank(agent);
        vm.expectRevert(AgentRegistry.NotListed.selector);
        vault.swap(address(adapter), address(usdg), address(rogue), 1e6, "");
    }

    function test_stale_feed_stops_stock_trading() public {
        vm.warp(block.timestamp + 27 hours); // weekend-style gap on a 24/5 feed
        vm.prank(agent);
        vm.expectRevert(AgentRegistry.Stale.selector);
        vault.swap(address(adapter), address(usdg), address(nvda), 1e6, "");
    }

    function test_corporate_action_window_blocks_trading() public {
        nvda.schedule(2e18, block.timestamp + 12 hours); // 2:1 split tomorrow morning
        vm.prank(agent);
        vm.expectRevert(AgentRegistry.CorporateAction.selector);
        vault.swap(address(adapter), address(usdg), address(nvda), 1e6, "");
    }

    function test_adapter_cannot_reenter_or_steal() public {
        adapter.setMode(MockSwapAdapter.Mode.Reenter);
        vm.prank(agent);
        vm.expectRevert();
        vault.swap(address(adapter), address(usdg), address(nvda), 1e6, "");
        adapter.setMode(MockSwapAdapter.Mode.Steal);
        vm.prank(agent);
        vm.expectRevert();
        vault.swap(address(adapter), address(usdg), address(nvda), 1e6, "");
        assertEq(usdg.balanceOf(address(vault)), 20_000e6, "untouched");
    }

    function test_registry_removal_is_instant() public {
        vm.prank(safe);
        registry.removeAdapter(address(adapter));
        vm.prank(agent);
        vm.expectRevert(AgentVault.NotAdapter.selector);
        vault.swap(address(adapter), address(usdg), address(nvda), 1e6, "");
    }

    // ───────────────────────────── venue funding ─────────────────────────────

    function test_venue_funding_only_to_owner_account() public {
        vm.prank(agent);
        vm.expectRevert(AgentVault.NoVenueAccount.selector);
        vault.fundVenue(address(venue), address(usdg), 1_000e6);
        vm.prank(agent); // agent cannot set the destination
        vm.expectRevert(AgentVault.NotOwner.selector);
        vault.setVenueAccount(address(venue), bytes32(uint256(0xBAD)));
        vm.prank(owner);
        vault.setVenueAccount(address(venue), ACCT);
        vm.prank(agent);
        vault.fundVenue(address(venue), address(usdg), 1_000e6);
        assertEq(venue.credited(ACCT, address(usdg)), 1_000e6, "credited to owner account");
        assertEq(vault.headroomUsd6(), 9_000e6, "counts toward day cap");
    }

    function test_venue_greedy_gateway_reverts() public {
        vm.prank(owner);
        vault.setVenueAccount(address(venue), ACCT);
        venue.setGreedy(true);
        vm.prank(agent);
        vm.expectRevert();
        vault.fundVenue(address(venue), address(usdg), 1_000e6);
    }

    function test_unlisted_venue() public {
        vm.prank(owner);
        vault.setVenueAccount(address(0x1234), ACCT);
        vm.prank(agent);
        vm.expectRevert(AgentVault.NotVenue.selector);
        vault.fundVenue(address(0x1234), address(usdg), 1e6);
    }

    // ───────────────────────────── exit is never gated ─────────────────────────────

    function test_owner_withdraws_anytime_agent_never() public {
        vm.prank(agent);
        vm.expectRevert(AgentVault.NotOwner.selector);
        vault.withdraw(address(usdg), agent, 1);
        vm.prank(safe); // brand Safe has no path either
        vm.expectRevert(AgentVault.NotOwner.selector);
        vault.withdraw(address(usdg), safe, 1);
        // registry delists everything and feeds die: exit still works
        vm.startPrank(safe);
        registry.delistAsset(address(usdg));
        registry.removeAdapter(address(adapter));
        vm.stopPrank();
        vm.warp(block.timestamp + 365 days);
        vm.prank(owner);
        vault.withdraw(address(usdg), owner, type(uint256).max);
        assertEq(usdg.balanceOf(owner), 20_000e6, "full exit");
    }

    function test_revoke_kills_agent() public {
        vm.prank(owner);
        vault.revoke();
        assertFalse(vault.agentLive(), "dead");
        vm.prank(agent);
        vm.expectRevert(AgentVault.NotAgent.selector);
        vault.swap(address(adapter), address(usdg), address(nvda), 1e6, "");
    }

    function test_withdrawBySig_and_replay() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 sh = keccak256(
            abi.encode(
                factory.WITHDRAW_TYPEHASH(), address(vault), address(usdg), owner, 500e6, factory.nonces(owner), deadline
            )
        );
        bytes memory sig = _sig(ownerPk, factory.digest(sh));
        vm.prank(relayer);
        factory.withdrawBySig(address(vault), address(usdg), owner, 500e6, deadline, sig);
        assertEq(usdg.balanceOf(owner), 500e6, "relayed exit");
        vm.prank(relayer);
        vm.expectRevert(AgentVaultFactory.BadSigner.selector); // nonce moved on
        factory.withdrawBySig(address(vault), address(usdg), owner, 500e6, deadline, sig);
    }

    function test_withdrawBySig_cannot_redirect() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 sh = keccak256(
            abi.encode(
                factory.WITHDRAW_TYPEHASH(), address(vault), address(usdg), owner, 500e6, factory.nonces(owner), deadline
            )
        );
        bytes memory sig = _sig(ownerPk, factory.digest(sh));
        vm.prank(relayer);
        vm.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.withdrawBySig(address(vault), address(usdg), relayer, 500e6, deadline, sig);
        vm.warp(deadline + 1);
        vm.prank(relayer);
        vm.expectRevert(AgentVaultFactory.Expired.selector);
        factory.withdrawBySig(address(vault), address(usdg), owner, 500e6, deadline, sig);
    }

    function test_revokeBySig() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 sh = keccak256(abi.encode(factory.REVOKE_TYPEHASH(), address(vault), factory.nonces(owner), deadline));
        bytes memory sig = _sig(ownerPk, factory.digest(sh));
        vm.prank(relayer);
        factory.revokeBySig(address(vault), deadline, sig);
        assertFalse(vault.agentLive(), "revoked by relay");
    }

    function test_bad_policy_rejected() public {
        Policy memory p = _policy();
        p.maxSlippageBps = 2_001;
        vm.prank(owner);
        vm.expectRevert(AgentVault.BadPolicy.selector);
        vault.setPolicy(p);
        p = _policy();
        p.maxTradeUsd6 = p.dayCapUsd6 + 1;
        vm.prank(owner);
        vm.expectRevert(AgentVault.BadPolicy.selector);
        vault.setPolicy(p);
    }

    // ───────────────────────────── fuzz ─────────────────────────────

    /// The agent can never move more than the day cap in one UTC day, whatever sequence of sizes it tries.
    function testFuzz_day_cap_holds(uint256 a, uint256 b, uint256 c) public {
        uint256[3] memory sizes = [bound(a, 1, 6_000e6), bound(b, 1, 6_000e6), bound(c, 1, 6_000e6)];
        uint256 moved;
        for (uint256 i; i < 3; ++i) {
            vm.prank(agent);
            (bool ok,) = address(vault).call(
                abi.encodeCall(AgentVault.swap, (address(adapter), address(usdg), address(nvda), sizes[i], ""))
            );
            if (ok) moved += sizes[i];
        }
        assertTrue(moved <= 10_000e6, "cap held");
        assertEq(20_000e6 - usdg.balanceOf(address(vault)), moved, "accounting");
    }

    function test_day_cap_rolls_and_cannot_double_at_midnight() public {
        // the old count started again at 00:00 UTC: cap spent at 23:59, cap spent again at 00:01
        uint256 midnight = (block.timestamp / 1 days + 1) * 1 days;
        vm.warp(midnight - 1 minutes);
        nvdaFeed.pushNow(200e8);
        vm.startPrank(agent);
        vault.swap(address(adapter), address(usdg), address(nvda), 5_000e6, "");
        vault.swap(address(adapter), address(usdg), address(nvda), 5_000e6, "");
        vm.stopPrank();
        assertEq(vault.headroomUsd6(), 0, "cap used");
        vm.warp(midnight + 1 minutes);
        assertEq(vault.headroomUsd6(), 0, "no fresh allowance at midnight");
        vm.prank(agent);
        vm.expectRevert(AgentVault.DayCapHit.selector);
        vault.swap(address(adapter), address(usdg), address(nvda), 1e6, "");

        // still held one second short of 24 hours after the spend
        vm.warp(midnight - 1 minutes + 1 days - 1);
        nvdaFeed.pushNow(200e8);
        vm.prank(agent);
        vm.expectRevert(AgentVault.DayCapHit.selector);
        vault.swap(address(adapter), address(usdg), address(nvda), 1e6, "");
        // and free again once the spend's bucket has left the window (27 hours at most)
        vm.warp(midnight - 1 minutes + 27 hours);
        nvdaFeed.pushNow(200e8);
        assertEq(vault.headroomUsd6(), 10_000e6, "window moved on");
        assertEq(vault.dayUsedUsd6(), 0, "nothing counted");
        vm.prank(agent);
        vault.swap(address(adapter), address(usdg), address(nvda), 5_000e6, "");
        assertEq(vault.dayUsedUsd6(), 5_000e6, "counted in the new window");
    }

    function testFuzz_any_24h_stays_inside_the_day_cap(uint256 seed) public {
        // random spends at random gaps: the total inside every trailing 24 hours never passes the cap
        usdg.mint(address(vault), 200_000e6);
        uint256[24] memory at;
        uint256[24] memory amt;
        for (uint256 i; i < 24; ++i) {
            seed = uint256(keccak256(abi.encode(seed, i)));
            vm.warp(block.timestamp + (seed % 7 hours));
            nvdaFeed.pushNow(200e8);
            uint256 size = 1e6 + ((seed >> 64) % 5_000e6);
            vm.prank(agent);
            (bool ok,) = address(vault).call(
                abi.encodeCall(AgentVault.swap, (address(adapter), address(usdg), address(nvda), size, ""))
            );
            at[i] = block.timestamp;
            amt[i] = ok ? size : 0;
            uint256 inDay;
            for (uint256 j; j <= i; ++j) {
                if (at[i] - at[j] < 1 days) inDay += amt[j];
            }
            assertTrue(inDay <= 10_000e6, "more than the cap inside 24 hours");
        }
    }

    function test_slippage_bound_is_capped() public {
        Policy memory p = _policy();
        p.maxSlippageBps = 501;
        vm.prank(owner);
        vm.expectRevert(AgentVault.BadPolicy.selector);
        vault.setPolicy(p);
        p.maxSlippageBps = 500;
        vm.prank(owner);
        vault.setPolicy(p); // the cap itself is allowed
        assertEq(uint256(vault.MAX_SLIPPAGE_BPS()), 500, "cap");
    }

    function test_owner_withdraws_everything_with_the_day_cap_used_up() public {
        vm.startPrank(agent);
        vault.swap(address(adapter), address(usdg), address(nvda), 5_000e6, "");
        vault.swap(address(adapter), address(usdg), address(nvda), 5_000e6, "");
        vm.stopPrank();
        assertEq(vault.headroomUsd6(), 0, "cap used");
        vm.startPrank(owner);
        vault.withdraw(address(usdg), owner, type(uint256).max);
        vault.withdraw(address(nvda), owner, type(uint256).max);
        vm.stopPrank();
        assertEq(usdg.balanceOf(address(vault)) + nvda.balanceOf(address(vault)), 0, "everything out");
    }

    function test_adapter_returning_extra_input_reverts_by_name() public {
        GenerousAdapter g = new GenerousAdapter();
        GenerousVenue gv = new GenerousVenue();
        usdg.mint(address(g), 1_000e6);
        usdg.mint(address(gv), 1_000e6);
        nvda.mint(address(g), 10e18);
        vm.startPrank(safe);
        registry.queueAdapter(address(g));
        registry.queueVenue(address(gv));
        vm.stopPrank();
        vm.warp(block.timestamp + 1 days);
        registry.applyAdapter(address(g));
        registry.applyVenue(address(gv));
        nvdaFeed.pushNow(200e8);
        vm.prank(owner);
        vault.setVenueAccount(address(gv), ACCT);
        uint256 before = usdg.balanceOf(address(vault));
        vm.prank(agent);
        vm.expectRevert(AgentVault.OverReturn.selector);
        vault.swap(address(g), address(usdg), address(nvda), 1_000e6, "");
        vm.prank(agent);
        vm.expectRevert(AgentVault.OverReturn.selector);
        vault.fundVenue(address(gv), address(usdg), 100e6);
        assertEq(usdg.balanceOf(address(vault)), before, "vault balance unchanged");
    }

    function test_failed_approve_names_itself() public {
        NoApproveToken bad = new NoApproveToken();
        bad.mint(address(vault), 1_000e6);
        vm.prank(safe);
        registry.queueAsset(address(bad), Asset(true, true, false, false, 6, 0, 0, address(0)));
        vm.warp(block.timestamp + 1 days);
        registry.applyAsset(address(bad));
        nvdaFeed.pushNow(200e8);
        vm.prank(agent);
        vm.expectRevert(AgentVault.ApproveFailed.selector);
        vault.swap(address(adapter), address(bad), address(nvda), 100e6, "");
        // the owner still takes the odd token out
        vm.prank(owner);
        vault.withdraw(address(bad), owner, type(uint256).max);
        assertEq(bad.balanceOf(owner), 1_000e6, "owner exit works for a token that refuses approvals");
    }

    function test_stray_eth_goes_out_to_the_owner_only() public {
        // ETH sent to the address before the vault exists (counterfactual funding by mistake)
        bytes32 salt2 = keccak256("strategy-eth");
        address predicted = factory.vaultOf(owner, salt2);
        vm.deal(predicted, 3 ether);
        vm.prank(owner);
        AgentVault v2 = AgentVault(factory.open(salt2, _policy()));
        assertEq(address(v2), predicted, "same address");
        assertEq(address(v2).balance, 3 ether, "ETH sits in the vault");

        vm.prank(agent);
        vm.expectRevert(AgentVault.NotOwner.selector);
        v2.withdrawEth(agent, 1 ether);
        vm.prank(attacker);
        vm.expectRevert(AgentVault.NotOwner.selector);
        v2.withdrawEth(attacker, 1 ether);

        address payable dest = payable(address(0xD357));
        vm.prank(owner);
        v2.withdrawEth(dest, 1 ether);
        vm.prank(owner);
        v2.withdrawEth(dest, type(uint256).max);
        assertEq(dest.balance, 3 ether, "all ETH out");
        assertEq(address(v2).balance, 0, "vault holds no ETH");
        // token exit is untouched by any of this
        usdg.mint(address(v2), 50e6);
        vm.prank(owner);
        v2.withdraw(address(usdg), owner, type(uint256).max);
        assertEq(usdg.balanceOf(address(v2)), 0, "owner withdraws everything");
    }
}

/// @dev pulls the input, then hands back more of it than it took (and some output, so only the input side is wrong)
contract GenerousAdapter {
    function swap(address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut, address to, bytes calldata)
        external
        returns (uint256)
    {
        IERC20(tokenIn).transferFrom(msg.sender, address(this), amountIn);
        IERC20(tokenIn).transfer(to, amountIn + 1);
        IERC20(tokenOut).transfer(to, minOut);
        return minOut;
    }
}

contract GenerousVenue {
    function deposit(address token, uint256, bytes32) external {
        IERC20(token).transfer(msg.sender, 1);
    }
}

/// @dev a token whose approve always returns false
contract NoApproveToken {
    mapping(address => uint256) public balanceOf;

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
    }

    function approve(address, uint256) external pure returns (bool) {
        return false;
    }

    function transfer(address to, uint256 a) external returns (bool) {
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        return true;
    }
}
