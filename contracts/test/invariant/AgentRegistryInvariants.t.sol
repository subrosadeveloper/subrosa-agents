// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AgentFixture} from "../utils/AgentFixture.sol";
import {vmx} from "../utils/VmExt.sol";
import {AgentRegistry} from "../../src/AgentRegistry.sol";
import {AgentVault} from "../../src/AgentVault.sol";
import {Asset} from "../../src/libraries/AgentTypes.sol";
import {MockUSDC} from "../../src/mocks/MockUSDC.sol";
import {MockERC20} from "../../src/mocks/MockERC20.sol";
import {MockPriceSource} from "../../src/mocks/MockPriceSource.sol";
import {MockSwapAdapter} from "../../src/mocks/MockSwapAdapter.sol";

/// @notice Drives the registry through random queues, applies (early, in the window and after GRACE), cancels,
///         instant removals, delay changes, ownership hand-overs and outsider or agent calls to every owner function,
///         while a live vault holds funds. A ghost model of the registry is updated only on the transitions the rules
///         allow; any success the rules forbid, or any refusal of a call the rules allow, is counted.
contract RegistryHandler {
    AgentRegistry public registry;
    AgentVault public vault;
    address[4] public tokens; //   usdc (fixed 1 USD), nvda, tsla, extra (unlisted at start)
    address[2] public feeds;
    address[2] public adapters; // adapter (listed at start), adapter2 (unlisted)
    address[3] public owners; //   the Safe and two successor Safes
    address public agent;
    address public attacker;
    address public vaultOwner;

    // ghost model
    mapping(address => bool) public gListed;
    mapping(address => address) public gSource;
    mapping(address => uint64) public gEta;
    mapping(address => address) public gPendSource;
    mapping(address => bool) public gAdapter;
    mapping(address => uint64) public gAdEta;
    uint64 public gDelay;
    uint64 public gPendDelay;
    uint64 public gPendDelayEta;
    address public gOwner;
    address public gPendingOwner;

    // counters
    uint256 public unauthorized; // an owner-only call that succeeded from someone else
    uint256 public early; //        an apply that succeeded before its eta (or with nothing queued)
    uint256 public late; //         an apply that succeeded after eta + GRACE
    uint256 public stuck; //        an allowed call (owner queue, in-window apply, removal) that reverted
    uint256 public agentTook; //    the agent key moved vault funds out
    uint256 public applied; //      successful applies
    uint256 public expiredRefused; // applies refused because the window had closed
    uint256 public calls;
    uint256 public applyCalls;

    struct Deps {
        AgentRegistry registry;
        AgentVault vault;
        address[4] tokens;
        address[2] feeds;
        address[2] adapters;
        address[3] owners;
        address agent;
        address attacker;
        address vaultOwner;
    }

    constructor(Deps memory d) {
        (registry, vault, tokens, feeds, adapters, owners) =
        (d.registry, d.vault, d.tokens, d.feeds, d.adapters, d.owners);
        (agent, attacker, vaultOwner) = (d.agent, d.attacker, d.vaultOwner);
        for (uint256 i; i < 4; i++) {
            Asset memory a = registry.asset(tokens[i]);
            gListed[tokens[i]] = a.listed;
            gSource[tokens[i]] = a.source;
        }
        gAdapter[adapters[0]] = registry.isAdapter(adapters[0]);
        gAdapter[adapters[1]] = registry.isAdapter(adapters[1]);
        gDelay = registry.delay();
        gOwner = registry.owner();
    }

    function _tok(uint256 i) internal view returns (address) {
        return tokens[i % 4];
    }

    function _cfg(address t, uint256 seed) internal view returns (Asset memory) {
        if (t == tokens[0]) return Asset(true, true, 6, address(0));
        return Asset(true, false, 18, feeds[seed % 2]);
    }

    /// Before an apply, usually jump: a quarter of the time to just before the eta, half the time into the window
    ///  [eta, eta + GRACE], a quarter of the time past the window (the change is dead and must be refused).
    function _maybeWarp(uint64 eta, uint256 seed) internal {
        seed = uint256(keccak256(abi.encode(seed))); // fuzzer seeds are often small; spread them over the range
        if (eta == 0 || seed % 8 == 0) return;
        uint256 r = seed >> 8;
        uint256 grace = registry.GRACE();
        uint256 to;
        if (seed % 4 == 0) to = eta - 1 - r % 1 days;
        else if (seed % 4 == 3) to = uint256(eta) + grace + 1 + r % 2 days;
        else to = eta + r % (grace + 1);
        if (to > block.timestamp) vmx.warp(to);
    }

    function _inWindow(uint64 eta) internal view returns (bool) {
        return eta != 0 && block.timestamp >= eta && block.timestamp <= uint256(eta) + registry.GRACE();
    }

    function _judgeApply(bool ok, uint64 eta) internal {
        applyCalls++;
        bool allowed = _inWindow(eta);
        if (ok) {
            applied++;
            if (eta == 0 || block.timestamp < eta) early++;
            else if (block.timestamp > uint256(eta) + registry.GRACE()) late++;
        } else if (allowed) {
            stuck++;
        } else if (eta != 0 && block.timestamp > uint256(eta) + registry.GRACE()) {
            expiredRefused++;
        }
    }

    // ───────────────────────────── adding power ─────────────────────────────

    function queueAsset(uint256 i, uint256 seed) external {
        calls++;
        _queueAsset(_tok(i), seed);
    }

    function _queueAsset(address t, uint256 seed) internal {
        Asset memory c = _cfg(t, seed);
        vmx.prank(gOwner);
        try registry.queueAsset(t, c) {
            gEta[t] = uint64(block.timestamp) + gDelay;
            gPendSource[t] = c.source;
        } catch {
            stuck++;
        }
    }

    function applyAsset(uint256 i, uint256 seed) external {
        calls++;
        address t = _tok(i);
        if (gEta[t] == 0 && seed % 8 != 7) _queueAsset(t, seed >> 3); // mostly: queue, then apply
        _maybeWarp(gEta[t], seed);
        uint64 eta = gEta[t];
        vmx.prank(address(uint160(0x7000 + seed % 7))); // anyone may apply
        try registry.applyAsset(t) {
            _judgeApply(true, eta);
            gListed[t] = true;
            gSource[t] = gPendSource[t];
            gEta[t] = 0;
        } catch {
            _judgeApply(false, eta);
        }
    }

    function queueAdapter(uint256 j) external {
        calls++;
        _queueAdapter(adapters[j % 2]);
    }

    function _queueAdapter(address a) internal {
        vmx.prank(gOwner);
        try registry.queueAdapter(a) {
            gAdEta[a] = uint64(block.timestamp) + gDelay;
        } catch {
            stuck++;
        }
    }

    function applyAdapter(uint256 j, uint256 seed) external {
        calls++;
        address a = adapters[j % 2];
        if (gAdEta[a] == 0 && seed % 8 != 7) _queueAdapter(a);
        _maybeWarp(gAdEta[a], seed);
        uint64 eta = gAdEta[a];
        try registry.applyAdapter(a) {
            _judgeApply(true, eta);
            gAdapter[a] = true;
            gAdEta[a] = 0;
        } catch {
            _judgeApply(false, eta);
        }
    }

    /// A delay inside [MIN, MAX] must queue; one outside must be refused.
    function queueDelay(uint64 d, bool outOfBounds) external {
        calls++;
        _queueDelay(d, outOfBounds);
    }

    function _queueDelay(uint64 d, bool outOfBounds) internal {
        uint64 lo = registry.MIN_DELAY();
        uint64 hi = registry.MAX_DELAY();
        d = outOfBounds ? (d % 2 == 0 ? lo - 1 : hi + 1 + d % 1 days) : lo + d % (hi - lo + 1);
        vmx.prank(gOwner);
        try registry.queueDelay(d) {
            if (outOfBounds) unauthorized++; // a delay out of bounds is a power nobody holds
            gPendDelay = d;
            gPendDelayEta = uint64(block.timestamp) + gDelay;
        } catch {
            if (!outOfBounds) stuck++;
        }
    }

    function applyDelay(uint256 seed) external {
        calls++;
        if (gPendDelayEta == 0 && seed % 8 != 7) _queueDelay(uint64(seed >> 3), false);
        _maybeWarp(gPendDelayEta, seed);
        uint64 eta = gPendDelayEta;
        try registry.applyDelay() {
            _judgeApply(true, eta);
            gDelay = gPendDelay;
            gPendDelay = 0;
            gPendDelayEta = 0;
        } catch {
            _judgeApply(false, eta);
        }
    }

    // ───────────────────────────── removing power: instant ─────────────────────────────

    function delistAsset(uint256 i, uint8 dice) external {
        calls++;
        if (dice % 3 != 0) return;
        address t = _tok(i);
        vmx.prank(gOwner);
        try registry.delistAsset(t) {
            gListed[t] = false;
            gSource[t] = address(0);
            gEta[t] = 0;
        } catch {
            stuck++;
        }
    }

    function removeAdapter(uint256 j, uint8 dice) external {
        calls++;
        if (dice % 3 != 0) return;
        address a = adapters[j % 2];
        vmx.prank(gOwner);
        try registry.removeAdapter(a) {
            gAdapter[a] = false;
            gAdEta[a] = 0;
        } catch {
            stuck++;
        }
    }

    function cancel(uint256 kind, uint256 k) external {
        calls++;
        vmx.prank(gOwner);
        if (kind % 3 == 0) {
            address t = _tok(k);
            try registry.cancelQueuedAsset(t) {
                if (gEta[t] == 0) unauthorized++;
                gEta[t] = 0;
            } catch {
                if (gEta[t] != 0) stuck++;
            }
        } else if (kind % 3 == 1) {
            address a = adapters[k % 2];
            try registry.cancelQueuedAdapter(a) {
                if (gAdEta[a] == 0) unauthorized++;
                gAdEta[a] = 0;
            } catch {
                if (gAdEta[a] != 0) stuck++;
            }
        } else {
            try registry.cancelQueuedDelay() {
                gPendDelay = 0;
                gPendDelayEta = 0;
            } catch {
                stuck++;
            }
        }
    }

    // ───────────────────────────── ownership ─────────────────────────────

    function transferOwnership(uint256 k) external {
        calls++;
        address to = owners[k % 3];
        vmx.prank(gOwner);
        try registry.transferOwnership(to) {
            gPendingOwner = to;
        } catch {
            stuck++;
        }
    }

    function acceptOwnership(bool byPending) external {
        calls++;
        address who = byPending && gPendingOwner != address(0) ? gPendingOwner : attacker;
        vmx.prank(who);
        try registry.acceptOwnership() {
            if (who != gPendingOwner) unauthorized++;
            gOwner = who;
            gPendingOwner = address(0);
        } catch {
            if (who == gPendingOwner) stuck++;
        }
    }

    // ───────────────────────────── outsiders and the agent ─────────────────────────────

    /// The attacker or the vault's agent key calls one owner-only function; every one must refuse.
    function intrude(uint256 sel, uint256 k, bool asAgent) external {
        calls++;
        address who = asAgent ? agent : attacker;
        address t = _tok(k);
        address a = adapters[k % 2];
        uint256 s = sel % 10;
        bytes memory data;
        if (s == 0) data = abi.encodeCall(AgentRegistry.queueAsset, (t, _cfg(t, k)));
        else if (s == 1) data = abi.encodeCall(AgentRegistry.queueAdapter, (a));
        else if (s == 2) data = abi.encodeCall(AgentRegistry.queueDelay, (uint64(1 days)));
        else if (s == 3) data = abi.encodeCall(AgentRegistry.delistAsset, (t));
        else if (s == 4) data = abi.encodeCall(AgentRegistry.removeAdapter, (a));
        else if (s == 5) data = abi.encodeCall(AgentRegistry.cancelQueuedAsset, (t));
        else if (s == 6) data = abi.encodeCall(AgentRegistry.cancelQueuedAdapter, (a));
        else if (s == 7) data = abi.encodeCall(AgentRegistry.cancelQueuedDelay, ());
        else if (s == 8) data = abi.encodeWithSignature("transferOwnership(address)", who);
        else data = abi.encodeWithSignature("acceptOwnership()");
        vmx.prank(who); // the prank covers only the next call, so the calldata is built first
        (bool ok,) = address(registry).call(data);
        if (ok) unauthorized++;
    }

    /// The agent key tries to take vault funds to itself or anyone; it must never succeed.
    function agentWithdraws(uint256 i, uint256 amount, bool toOwner) external {
        calls++;
        address t = _tok(i);
        uint256 bal = MockERC20(t).balanceOf(address(vault));
        vmx.prank(agent);
        try vault.withdraw(t, toOwner ? vaultOwner : agent, amount % (bal + 1)) {
            if (amount % (bal + 1) > 0) agentTook++;
        } catch {}
    }

    function deposit(uint256 i, uint256 amount) external {
        calls++;
        address t = _tok(i);
        if (t == tokens[0]) MockUSDC(t).mint(address(vault), amount % 100_000e6);
        else MockERC20(t).mint(address(vault), amount % 1_000e18);
    }

    function warp(uint256 secs) external {
        calls++;
        vmx.warp(block.timestamp + secs % 20 days);
    }
}

contract AgentRegistryInvariantTest is AgentFixture {
    RegistryHandler internal handler;
    MockERC20 internal extra;
    MockSwapAdapter internal adapter2;

    error ExitProbe(bool ok);

    function setUp() public override {
        super.setUp();
        extra = new MockERC20("XTR", "XTR", 18);
        adapter2 = new MockSwapAdapter();
        handler = new RegistryHandler(
            RegistryHandler.Deps(
                registry,
                vault,
                [address(usdc), address(nvda), address(tsla), address(extra)],
                [address(nvdaFeed), address(tslaFeed)],
                [address(adapter), address(adapter2)],
                [safe, address(0x5AFE2), address(0x5AFE3)],
                agent,
                attacker,
                owner
            )
        );
    }

    function targetContracts() public view returns (address[] memory t) {
        t = new address[](1);
        t[0] = address(handler);
    }

    function _toks() internal view returns (address[4] memory) {
        return [address(usdc), address(nvda), address(tsla), address(extra)];
    }

    /// @notice Only the current owner changed anything, and ownership moved only by the pending owner accepting.
    function invariant_registry_only_owner() public view {
        assertEq(handler.unauthorized(), 0, "an owner-only call succeeded from someone else");
        assertEq(registry.owner(), handler.gOwner(), "owner moved off the model");
        assertEq(registry.pendingOwner(), handler.gPendingOwner(), "pending owner moved off the model");
    }

    /// @notice Every addition (asset, re-pointed source, adapter, delay) waited out its eta and was applied inside
    ///         [eta, eta + GRACE]; after GRACE it is dead. An apply inside the window was never refused.
    function invariant_registry_additions_wait_and_expire() public view {
        assertEq(handler.early(), 0, "an addition applied before its eta");
        assertEq(handler.late(), 0, "an addition applied after eta + GRACE");
        assertEq(handler.stuck(), 0, "an allowed owner call or in-window apply was refused");
    }

    /// @notice The live registry equals the ghost model: listings, sources, adapters, queued etas and the delay.
    ///         Removals were instant and also dropped any queued re-add.
    function invariant_registry_matches_model() public view {
        address[4] memory t = _toks();
        for (uint256 i; i < 4; i++) {
            Asset memory a = registry.asset(t[i]);
            assertEq(a.listed, handler.gListed(t[i]), "listed off the model");
            assertEq(a.source, handler.gSource(t[i]), "source off the model");
            (, uint64 eta) = registry.pendingAsset(t[i]);
            assertEq(uint256(eta), uint256(handler.gEta(t[i])), "asset eta off the model");
        }
        address[2] memory ad = [address(adapter), address(adapter2)];
        for (uint256 j; j < 2; j++) {
            assertEq(registry.isAdapter(ad[j]), handler.gAdapter(ad[j]), "adapter off the model");
            assertEq(uint256(registry.pendingAdapter(ad[j])), uint256(handler.gAdEta(ad[j])), "adapter eta off");
        }
        assertEq(uint256(registry.delay()), uint256(handler.gDelay()), "delay off the model");
        assertEq(uint256(registry.pendingDelayEta()), uint256(handler.gPendDelayEta()), "delay eta off the model");
        assertTrue(
            registry.delay() >= registry.MIN_DELAY() && registry.delay() <= registry.MAX_DELAY(), "delay out of bounds"
        );
    }

    /// @notice Whatever the registry state (everything delisted, adapters removed, owner handed over), the agent
    ///         key never moved vault funds and the vault owner can still withdraw every token in full.
    function invariant_registry_never_gates_owner_exit() public {
        assertEq(handler.agentTook(), 0, "agent key withdrew vault funds");
        try this.probeExit() {
            fail("probe must revert");
        } catch (bytes memory err) {
            assertEq(keccak256(err), keccak256(abi.encodeWithSelector(ExitProbe.selector, true)), "owner exit blocked");
        }
    }

    function probeExit() external {
        require(msg.sender == address(this));
        address[4] memory t = _toks();
        bool ok = true;
        for (uint256 i; i < 4; i++) {
            uint256 bal = MockERC20(t[i]).balanceOf(address(vault));
            uint256 before = MockERC20(t[i]).balanceOf(owner);
            vm.prank(owner);
            try vault.withdraw(t[i], owner, type(uint256).max) {
                if (MockERC20(t[i]).balanceOf(owner) - before != bal) ok = false;
                if (MockERC20(t[i]).balanceOf(address(vault)) != 0) ok = false;
            } catch {
                ok = false;
            }
        }
        revert ExitProbe(ok);
    }

    /// @notice Not vacuous: a run with 30 or more apply attempts applied at least one queued change (each attempt
    ///         lands in its window with odds of about 1 in 3, so 30 misses in a row is a broken handler, not luck).
    function afterInvariant() public view {
        if (handler.applyCalls() >= 30) assertGt(handler.applied(), 0, "vacuous: no queued change was ever applied");
    }
}
