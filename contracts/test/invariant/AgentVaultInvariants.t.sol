// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AgentFixture} from "../utils/AgentFixture.sol";
import {vmx} from "../utils/VmExt.sol";
import {AgentRegistry} from "../../src/AgentRegistry.sol";
import {AgentVault} from "../../src/AgentVault.sol";
import {Asset, Policy} from "../../src/libraries/AgentTypes.sol";
import {MockUSDC} from "../../src/mocks/MockUSDC.sol";
import {MockERC20} from "../../src/mocks/MockERC20.sol";
import {MockPriceSource} from "../../src/mocks/MockPriceSource.sol";
import {MockSwapAdapter} from "../../src/mocks/MockSwapAdapter.sol";

/// @notice Drives the vault through random agent swaps, day rollovers, policy changes, feed
///         updates, delistings, prices going stale, HyperCore binds and revokes. Ghost state records every successful
///         agent action and checks it against the policy in force at that moment.
contract VaultHandler {
    AgentVault public vault;
    AgentRegistry public registry;
    MockUSDC public usdc;
    MockERC20 public nvda;
    MockERC20 public tsla;
    MockPriceSource public nvdaFeed;
    MockPriceSource public tslaFeed;
    MockSwapAdapter public adapter;
    address public agent;
    address public owner;
    address public safe;

    mapping(uint256 day => uint256) public spentOnDay;
    uint256 public violations; // any successful action outside the policy in force
    uint256 public actions; //    successful agent actions
    uint256 public lastDay;
    uint256 public streak; //     swap attempts in a row that no rule allowed
    uint256 public maxStreak; //  the longest such run of attempts
    uint256 public heals; //      times _heal put a removed adapter, asset or agent back
    uint256 public tried; //      swap calls the policy and the registry allow at that moment
    uint256 public relists; //    adapter or asset put back after a removal (removal is never permanent for a run)
    mapping(address token => Asset) internal listing; // the fixture's listing, used to relist after a delist

    struct Deps {
        AgentVault vault;
        AgentRegistry registry;
        MockUSDC usdc;
        MockERC20 nvda;
        MockERC20 tsla;
        MockPriceSource nvdaFeed;
        MockPriceSource tslaFeed;
        MockSwapAdapter adapter;
        address agent;
        address owner;
        address safe;
    }

    constructor(Deps memory d) {
        (vault, registry, usdc, nvda, tsla) = (d.vault, d.registry, d.usdc, d.nvda, d.tsla);
        (nvdaFeed, tslaFeed, adapter) = (d.nvdaFeed, d.tslaFeed, d.adapter);
        (agent, owner, safe) = (d.agent, d.owner, d.safe);
        for (uint256 i; i < 3; i++) listing[_token(i)] = registry.asset(_token(i));
    }

    /// Feeds tick near the adapter's rates after a long warp, so a relisted asset can trade again at once.
    function _freshFeeds() internal {
        nvdaFeed.pushNow(200e8);
        tslaFeed.pushNow(400e8);
    }

    function _token(uint256 i) internal view returns (address) {
        i = i % 3;
        return i == 0 ? address(usdc) : i == 1 ? address(nvda) : address(tsla);
    }

    function _record(uint256 usd6) internal {
        (,, uint64 dayCap, uint64 maxTrade,) = vault.policy();
        uint256 day = block.timestamp / 1 days;
        spentOnDay[day] += usd6;
        lastDay = day;
        actions++;
        if (usd6 > maxTrade || spentOnDay[day] > dayCap) violations++;
    }

    /// Size an action in USD around the policy limits (up to 1.5x maxTrade), so some pass and some must fail.
    function _size(address t, uint256 seed) internal view returns (uint256 amount, uint256 usd6) {
        uint256 bal = MockUSDC(t).balanceOf(address(vault));
        if (bal == 0) return (0, 0);
        (,,, uint64 maxTrade,) = vault.policy();
        try registry.amountForUsd6(t, 1 + (seed % (uint256(maxTrade) * 3 / 2 + 1))) returns (uint256 a) {
            amount = a == 0 ? 1 : a;
        } catch {
            amount = 1 + (seed % bal);
        }
        if (amount > bal) amount = bal;
        try registry.valueUsd6(t, amount) returns (uint256 v) {
            usd6 = v;
        } catch {}
    }

    /// A swap every rule allows right now: live agent, listed adapter and tokens, both priced, inside maxTrade and
    /// inside the vault's own rolling day window. Such a swap may still fail on a price move (slippage), rarely.
    function _shouldPass(address tin, address tout, uint256 usd6) internal view returns (bool) {
        if (usd6 == 0 || !vault.agentLive() || !registry.isAdapter(address(adapter))) return false;
        if (!registry.asset(tin).listed || !registry.asset(tout).listed) return false;
        try registry.priceUsd18(tout) returns (uint256) {} catch { return false; }
        (,, uint64 dayCap, uint64 maxTrade,) = vault.policy();
        return usd6 <= maxTrade && vault.dayUsedUsd6() + usd6 <= dayCap;
    }

    /// After 8 swap attempts in a row that no rule allowed, the owner and the Safe put things back the way an
    /// operator would (relist through the timelock, re-arm the agent with the current caps, fresh prices), so no
    /// sequence the fuzzer builds leaves the rest of a run with nothing to do (review r1 P-D-03).
    function _heal() internal {
        _relistAdapter();
        for (uint256 i; i < 3; i++) _relistAsset(_token(i));
        if (!vault.agentLive()) {
            (,, uint64 dayCap, uint64 maxTrade, uint16 slip) = vault.policy();
            vmx.prank(owner);
            vault.setPolicy(Policy(agent, uint64(block.timestamp + 30 days), dayCap, maxTrade, slip));
        }
        _freshFeeds();
        streak = 0;
        heals++;
    }

    function swap(uint256 inIdx, uint256 outIdx, uint256 seed) external {
        if (streak >= 8) _heal();
        address tin = _token(inIdx);
        address tout = _token(outIdx);
        if (tin == tout) return;
        (uint256 amount, uint256 usd6) = _size(tin, seed);
        if (amount == 0) return;
        if (_shouldPass(tin, tout, usd6)) {
            tried++;
            streak = 0;
        } else if (++streak > maxStreak) {
            maxStreak = streak;
        }
        vmx.prank(agent);
        try vault.swap(address(adapter), tin, tout, amount, "") {
            _record(usd6);
        } catch {}
    }

    /// Time passes (0 to 30 h, so days roll over); feeds usually tick near the adapter's rates ($200 NVDA,
    /// $400 TSLA, +-0.3%), sometimes go quiet (weekend-style staleness).
    function warp(uint256 secs, bool feedsTick, uint256 px) external {
        vmx.warp(block.timestamp + (secs % 30 hours));
        if (feedsTick) {
            nvdaFeed.pushNow(int256(1994e7 + int256(px % 12e7)));
            tslaFeed.pushNow(int256(3988e7 + int256((px >> 64) % 24e7)));
        }
    }

    function setPolicy(uint64 dayCap, uint64 maxTrade, uint16 slip) external {
        dayCap = uint64(1e6 + (dayCap % 50_000e6));
        maxTrade = uint64(1e6 + (maxTrade % dayCap));
        if (maxTrade > dayCap) maxTrade = dayCap;
        vmx.prank(owner);
        vault.setPolicy(Policy(agent, uint64(block.timestamp + 30 days), dayCap, maxTrade, uint16(50 + slip % 451)));
    }

    /// Destructive moves fire on 1 call in 8 so most runs keep a live agent and listed assets.
    function revoke(uint8 dice) external {
        if (dice % 8 != 0) return;
        vmx.prank(owner);
        vault.revoke();
    }

    /// The owner binds, rebinds or clears the HyperCore account at random (store-only: must never move funds).
    function bind(uint160 who, uint8 dice) external {
        vmx.prank(owner);
        if (dice % 4 == 0) vault.bindHyperCoreAccount(address(0), address(0));
        else vault.bindHyperCoreAccount(address(who | 1), address(who | 2));
    }

    function delist(uint256 idx, uint8 dice) external {
        if (dice % 8 != 0) return;
        vmx.prank(safe);
        registry.delistAsset(_token(idx));
    }

    function removeAdapter(uint8 dice) external {
        if (dice % 8 != 0) return;
        vmx.prank(safe);
        registry.removeAdapter(address(adapter));
    }

    /// The Safe lists the adapter again through the timelock (queue, wait the delay, apply), so one removeAdapter does
    /// not leave the rest of the run with no possible action (review r1 P-D-03).
    function relistAdapter() external {
        _relistAdapter();
    }

    function _relistAdapter() internal {
        if (registry.isAdapter(address(adapter))) return;
        if (registry.pendingAdapter(address(adapter)) == 0) {
            vmx.prank(safe);
            registry.queueAdapter(address(adapter));
        }
        vmx.warp(registry.pendingAdapter(address(adapter)));
        registry.applyAdapter(address(adapter));
        _freshFeeds();
        relists++;
    }

    /// The Safe lists a delisted asset again with its first config, through the timelock.
    function relistAsset(uint256 idx) external {
        _relistAsset(_token(idx));
    }

    function _relistAsset(address t) internal {
        if (registry.asset(t).listed) return;
        (, uint64 eta) = registry.pendingAsset(t);
        if (eta == 0) {
            vmx.prank(safe);
            registry.queueAsset(t, listing[t]);
            (, eta) = registry.pendingAsset(t);
        }
        vmx.warp(eta);
        registry.applyAsset(t);
        _freshFeeds();
        relists++;
    }

    /// The source's last TSLA price is pushed back by up to 2 days: often past its 26 h bound, so trades stop.
    function staleFeed(uint256 age) external {
        tslaFeed.push(400e8, block.timestamp - (age % 2 days));
    }

    function ownerDeposits(uint256 amount) external {
        usdc.mint(address(vault), amount % 100_000e6);
    }

    function ownerWithdrawsSome(uint256 idx, uint256 amount) external {
        address t = _token(idx);
        uint256 bal = MockUSDC(t).balanceOf(address(vault));
        if (bal == 0) return;
        vmx.prank(owner);
        vault.withdraw(t, owner, amount % (bal + 1));
    }
}

contract AgentVaultInvariantTest is AgentFixture {
    VaultHandler internal handler;

    error ExitProbe(bool ok);

    function setUp() public override {
        super.setUp();
        adapter.setRate(address(tsla), address(usdc), 400e6);
        adapter.setRate(address(nvda), address(tsla), 5e17);
        adapter.setRate(address(tsla), address(nvda), 2e18);
        handler = new VaultHandler(
            VaultHandler.Deps(vault, registry, usdc, nvda, tsla, nvdaFeed, tslaFeed, adapter, agent, owner, safe)
        );
    }

    function targetContracts() public view returns (address[] memory t) {
        t = new address[](1);
        t[0] = address(handler);
    }

    // ─────────────────────────────── R6 ───────────────────────────────

    /// @notice Every successful agent action was within maxTradeUsd6, and the running total for its UTC day was
    ///         within dayCapUsd6 at that moment; the vault's own counter agrees with the ghost total.
    function invariant_day_cap() public view {
        assertEq(handler.violations(), 0, "agent spent outside the policy");
        if (handler.actions() > 0 && block.timestamp / 1 days == handler.lastDay()) {
            // the rolling window always covers the whole of the current UTC day so far
            assertTrue(vault.dayUsedUsd6() >= handler.spentOnDay(handler.lastDay()), "vault window < ghost day");
        }
    }

    /// @notice Not vacuous (review r1 P-D-03): a run with 4 or more swaps that every rule allowed at the time made at
    ///         least one that succeeded, and the handler can relist a removed adapter or asset, so invariant_day_cap is
    ///         exercised, not passed by an empty run. Runs with fewer such swaps (and shrunk sequences) are exempt.
    ///         And a removal is never permanent: no run has 24 swap attempts in a row that no rule allowed (the
    ///         handler heals after 8; without _heal one removeAdapter leaves every later attempt disallowed, and this
    ///         fails).
    function afterInvariant() public view {
        if (handler.tried() >= 4) assertGt(handler.actions(), 0, "vacuous: allowed swaps tried, none succeeded");
        assertTrue(handler.maxStreak() < 24, "vacuous: 24 swap attempts in a row with no swap possible");
    }

    /// @notice The HyperCore binding is always whole (both set or both zero).
    function invariant_binding_is_whole() public view {
        (address a, address r) = vault.hyperCoreBinding();
        assertTrue((a == address(0)) == (r == address(0)), "half binding");
    }

    // ─────────────────────────────── R7 ───────────────────────────────

    /// @notice Whatever state the handler reached, the owner can withdraw the full balance of every token the
    ///         vault holds. Probed in a reverting self-call so the invariant run's state is left untouched.
    function invariant_owner_exit_never_blocked() public {
        try this.probeExit() {
            fail("probe must revert");
        } catch (bytes memory err) {
            assertEq(keccak256(err), keccak256(abi.encodeWithSelector(ExitProbe.selector, true)), "owner exit blocked");
        }
    }

    function probeExit() external {
        require(msg.sender == address(this));
        address[3] memory toks = [address(usdc), address(nvda), address(tsla)];
        bool ok = true;
        for (uint256 i; i < 3; i++) {
            uint256 bal = MockUSDC(toks[i]).balanceOf(address(vault));
            uint256 before = MockUSDC(toks[i]).balanceOf(owner);
            vm.prank(owner);
            try vault.withdraw(toks[i], owner, type(uint256).max) {
                if (MockUSDC(toks[i]).balanceOf(owner) - before != bal) ok = false;
                if (MockUSDC(toks[i]).balanceOf(address(vault)) != 0) ok = false;
            } catch {
                ok = false;
            }
        }
        revert ExitProbe(ok);
    }
}
