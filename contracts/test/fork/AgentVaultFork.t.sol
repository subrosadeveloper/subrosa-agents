// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {TestBase} from "../utils/TestBase.sol";
import {vmx} from "../utils/VmExt.sol";
import {AgentRegistry} from "../../src/AgentRegistry.sol";
import {AgentVault} from "../../src/AgentVault.sol";
import {AgentVaultFactory} from "../../src/AgentVaultFactory.sol";
import {Policy, Asset} from "../../src/libraries/AgentTypes.sol";
import {IERC20} from "../../src/interfaces/IERC20.sol";
import {IERC8056} from "../../src/interfaces/IERC8056.sol";
import {AggregatorV3Interface} from "../../src/interfaces/AggregatorV3Interface.sol";
import {MockSwapAdapter} from "../../src/mocks/MockSwapAdapter.sol";
import {MockVenueGateway} from "../../src/mocks/MockVenueGateway.sol";

/// @notice Fork suite against real Robinhood Chain mainnet (4663) state: real USDG, the real TSLA Stock Token and
///         its Chainlink PROXY feed. Run with RHC_RPC_URL set (a local `anvil --fork-url` or the public RPC);
///         every test skips cleanly when it is unset. Nothing here broadcasts: forge forks in memory.
/// @dev    Addresses and the feed heartbeat are recorded in docs/research/chain-facts.md (2026-11-11).
contract AgentVaultForkTest is TestBase {
    address internal constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address internal constant TSLA = 0x322F0929c4625eD5bAd873c95208D54E1c003b2d;
    address internal constant TSLA_FEED = 0x4A1166a659A55625345e9515b32adECea5547C38; // "RHTSLA / USD" proxy
    uint256 internal constant USDG_BALANCE_SLOT = 1;
    /// Measured 2026-11-11 over 189 rounds (Nov 4 to Nov 11): weekday max gap 8.93 h, median 13 min, weekend gap
    /// 52.1 h. 26 h keeps every weekday fresh and lets the weekend go stale (swaps stop, exits unaffected).
    uint32 internal constant TSLA_MAX_STALE = 26 hours;

    address internal safe = address(0x5AFE);
    address internal agent = address(0xA6E7);
    address internal relayer = address(0x7E1A);
    address internal attacker = address(0xBAD);
    uint256 internal ownerPk = 0x0B0E5;
    address internal owner;

    AgentRegistry internal registry;
    AgentVaultFactory internal factory;
    AgentVault internal vault;
    MockSwapAdapter internal adapter;
    MockVenueGateway internal venue;
    bool internal forked;

    modifier onFork() {
        if (!forked) {
            vmx.skip(true);
            return;
        }
        _;
    }

    function setUp() public {
        string memory url = vmx.envOr("RHC_RPC_URL", string(""));
        if (bytes(url).length == 0) return; // R8: skip, never fail, without an RPC
        vmx.createSelectFork(url);
        forked = true;
        assertEq(block.chainid, 4663, "fork is not Robinhood Chain mainnet");
        owner = vmx.addr(ownerPk);

        // If the feed is past maxStale at fork time (weekend), price at its last update instead.
        (,,, uint256 updatedAt,) = AggregatorV3Interface(TSLA_FEED).latestRoundData();
        if (block.timestamp - updatedAt > TSLA_MAX_STALE) vmx.warp(updatedAt + 60);

        uint256 t0 = block.timestamp;
        registry = new AgentRegistry(safe, 1 days);
        adapter = new MockSwapAdapter();
        venue = new MockVenueGateway();
        vmx.startPrank(safe);
        registry.queueAsset(USDG, Asset(true, true, false, false, IERC20(USDG).decimals(), 0, 0, address(0)));
        registry.queueAsset(
            TSLA, Asset(true, false, true, true, IERC20(TSLA).decimals(), TSLA_MAX_STALE, 1 days, TSLA_FEED)
        );
        registry.queueAdapter(address(adapter));
        registry.queueVenue(address(venue));
        vmx.stopPrank();
        vmx.warp(t0 + 1 days);
        registry.applyAsset(USDG);
        registry.applyAsset(TSLA);
        registry.applyAdapter(address(adapter));
        registry.applyVenue(address(venue));
        vmx.warp(t0); // back to fork time so the real feed is as fresh as it really is

        factory = new AgentVaultFactory(registry);
        vmx.prank(owner);
        vault = AgentVault(factory.open(keccak256("fork"), Policy(agent, uint64(t0 + 30 days), 10_000e6, 5_000e6, 100)));
    }

    function _dealUsdg(address to, uint256 amount) internal {
        vmx.store(USDG, keccak256(abi.encode(to, USDG_BALANCE_SLOT)), bytes32(amount));
        assertEq(IERC20(USDG).balanceOf(to), amount, "USDG balance slot is not 1 any more");
    }

    // ─────────────────────────────── R2 ───────────────────────────────

    function test_fork_prices_real_tsla() public onFork {
        (, int256 answer,, uint256 updatedAt,) = AggregatorV3Interface(TSLA_FEED).latestRoundData();
        assertGt(uint256(answer), 0, "feed answer");
        assertTrue(block.timestamp - updatedAt <= TSLA_MAX_STALE, "feed fresh");
        uint256 feed18 = uint256(answer) * 10 ** (18 - AggregatorV3Interface(TSLA_FEED).decimals());

        uint256 px = registry.priceUsd18(TSLA);
        uint256 diff = px > feed18 ? px - feed18 : feed18 - px;
        assertTrue(diff * 100 <= feed18 * 2, "price of 1 TSLA not within 2% of the feed");

        // 1 whole TSLA valued in USD6 agrees with the feed too (multiplier embedded: applied zero extra times).
        uint256 v = registry.valueUsd6(TSLA, 1e18);
        uint256 feed6 = feed18 / 1e12;
        uint256 d6 = v > feed6 ? v - feed6 : feed6 - v;
        assertTrue(d6 * 100 <= feed6 * 2, "valueUsd6 of 1 TSLA not within 2% of the feed");
        assertEq(IERC8056(TSLA).uiMultiplier() > 0, true, "uiMultiplier readable");
    }

    // ─────────────────────────────── R3 ───────────────────────────────

    function test_fork_full_exit_with_everything_delisted() public onFork {
        _dealUsdg(address(vault), 12_345e6);

        vmx.startPrank(safe);
        registry.delistAsset(USDG);
        registry.delistAsset(TSLA);
        registry.removeAdapter(address(adapter));
        registry.removeVenue(address(venue));
        vmx.stopPrank();
        assertFalse(registry.asset(USDG).listed, "usdg delisted");
        assertFalse(registry.isAdapter(address(adapter)), "adapter removed");

        uint256 before = IERC20(USDG).balanceOf(owner);
        vmx.prank(owner);
        vault.withdraw(USDG, owner, type(uint256).max);
        assertEq(IERC20(USDG).balanceOf(address(vault)), 0, "vault emptied");
        assertEq(IERC20(USDG).balanceOf(owner) - before, 12_345e6, "owner got everything");
    }

    // ─────────────────────────────── R4 ───────────────────────────────

    function test_fork_withdraw_by_sig() public onFork {
        _dealUsdg(address(vault), 5_000e6);
        address to = address(0xC0FFEE);
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 sh = keccak256(
            abi.encode(
                factory.WITHDRAW_TYPEHASH(), address(vault), USDG, to, uint256(2_000e6), factory.nonces(owner), deadline
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vmx.sign(ownerPk, factory.digest(sh));
        bytes memory sig = abi.encodePacked(r, s, v);

        // A relayer swapping in its own `to` (or amount) breaks the signature.
        vmx.prank(relayer);
        vmx.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.withdrawBySig(address(vault), USDG, attacker, 2_000e6, deadline, sig);
        vmx.prank(relayer);
        vmx.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.withdrawBySig(address(vault), USDG, to, 5_000e6, deadline, sig);

        vmx.prank(relayer);
        factory.withdrawBySig(address(vault), USDG, to, 2_000e6, deadline, sig);
        assertEq(IERC20(USDG).balanceOf(to), 2_000e6, "signed to got it");
        assertEq(IERC20(USDG).balanceOf(relayer), 0, "relayer got nothing");
        assertEq(IERC20(USDG).balanceOf(attacker), 0, "attacker got nothing");
        assertEq(IERC20(USDG).balanceOf(address(vault)), 3_000e6, "rest stays");

        // Replay fails (nonce consumed).
        vmx.prank(relayer);
        vmx.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.withdrawBySig(address(vault), USDG, to, 2_000e6, deadline, sig);
    }

    // ─────────────────────────────── R5 ───────────────────────────────

    function test_fork_decimals_are_read() public onFork {
        assertEq(IERC20(USDG).decimals(), 6, "USDG decimals on chain");
        assertEq(IERC20(TSLA).decimals(), 18, "TSLA decimals on chain");
        assertEq(registry.asset(USDG).decimals, IERC20(USDG).decimals(), "registry USDG decimals = token");
        assertEq(registry.asset(TSLA).decimals, IERC20(TSLA).decimals(), "registry TSLA decimals = token");
        assertEq(registry.valueUsd6(USDG, 1e6), 1e6, "1 USDG = 1 USD");
    }

    // ─────────────────────────── evm_version ───────────────────────────

    /// @notice foundry.toml targets cancun. Prove the LIVE chain (not forge's local EVM) runs TSTORE, TLOAD and
    ///         MCOPY: an eth_call of init code that stores 42 transiently, loads it, MCOPYs it and returns it.
    function test_fork_cancun_opcodes_on_live_chain() public onFork {
        bytes memory ret = vmx.rpc("eth_call", '[{"data":"0x602a60005d60005c6000526020600060205e60206020f3"},"latest"]');
        assertEq(abi.decode(ret, (uint256)), 42, "TSTORE/TLOAD/MCOPY on 4663");
    }
}
