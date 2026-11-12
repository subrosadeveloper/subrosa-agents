// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {TestBase} from "../utils/TestBase.sol";
import {vmx} from "../utils/VmExt.sol";
import {AgentRegistry} from "../../src/AgentRegistry.sol";
import {Asset} from "../../src/libraries/AgentTypes.sol";
import {IERC8056} from "../../src/interfaces/IERC8056.sol";
import {AggregatorV3Interface} from "../../src/interfaces/AggregatorV3Interface.sol";

/// @notice RC2 (r1-registry-01) on real 4663 state: the AAPL Stock Token, whose multiplier change has already taken
///         effect (effectiveAt in the past, uiMultiplier == newUIMultiplier), and its real Chainlink proxy feed.
///         Run with RHC_RPC_URL set (a local `anvil --fork-url` or the public RPC); skips cleanly when unset.
/// @dev    AAPL effectiveAt 1794449600 (2026-11-12 02:13 UTC), multiplier 1001090616965388660 on both getters, feed
///         last updatedAt 1794435917, read at block 112231069 (ts 1794455094). Recorded in chain-facts.md.
contract RegistryCorporateActionForkTest is TestBase {
    address internal constant AAPL = 0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9;
    address internal constant AAPL_FEED = 0x6B22A786bAa607d76728168703a39Ea9C99f2cD0; // "RHAAPL / USD" proxy
    address internal safe = address(0x5AFE);
    bool internal forked;

    function setUp() public {
        string memory url = vmx.envOr("RHC_RPC_URL", string(""));
        if (bytes(url).length == 0) return;
        vmx.createSelectFork(url);
        forked = true;
        assertEq(block.chainid, 4663, "fork is not Robinhood Chain mainnet");
    }

    function _list(uint32 maxStale, uint32 guard) internal returns (AgentRegistry r) {
        uint256 t0 = block.timestamp;
        r = new AgentRegistry(safe, 1 days);
        vmx.prank(safe);
        r.queueAsset(AAPL, Asset(true, false, true, true, 18, maxStale, guard, AAPL_FEED));
        vmx.warp(t0 + 1 days);
        r.applyAsset(AAPL);
        vmx.warp(t0); // back to fork time: the real feed is exactly as fresh as it really is
    }

    /// The real token reports the new multiplier on both getters after effectiveAt. The guard must still refuse
    /// inside [at, at + guard]; the old multiplier-difference check skipped it.
    function test_fork_aapl_guard_holds_after_effective_time() public {
        if (!forked) {
            vmx.skip(true);
            return;
        }
        uint256 at = IERC8056(AAPL).effectiveAt();
        if (at == 0 || at > block.timestamp) {
            vmx.skip(true); // no past change on this block
            return;
        }
        assertEq(IERC8056(AAPL).uiMultiplier(), IERC8056(AAPL).newUIMultiplier(), "real token rolled over");
        (,,, uint256 updatedAt,) = AggregatorV3Interface(AAPL_FEED).latestRoundData();
        // Size staleness and the window to cover this block, so only the corporate-action rule can refuse.
        uint256 stale = block.timestamp - updatedAt + 1 hours;
        uint256 guard = block.timestamp - at + 1 hours;
        AgentRegistry r = _list(uint32(stale > 93600 ? stale : 93600), uint32(guard > 86400 ? guard : 86400));
        vmx.expectRevert(AgentRegistry.CorporateAction.selector);
        r.priceUsd18(AAPL);
    }

    /// The listing config as shipped (4663.json: maxStale 93600, actionGuard 86400): refuse inside the window, and
    /// after it while the feed's last round still predates the change; otherwise price normally.
    function test_fork_aapl_listing_config() public {
        if (!forked) {
            vmx.skip(true);
            return;
        }
        uint256 at = IERC8056(AAPL).effectiveAt();
        (,,, uint256 updatedAt,) = AggregatorV3Interface(AAPL_FEED).latestRoundData();
        if (block.timestamp - updatedAt > 93600) {
            vmx.skip(true); // weekend: Stale wins, nothing to show
            return;
        }
        AgentRegistry r = _list(93600, 86400);
        bool inWindow = at != 0 && block.timestamp + 86400 >= at && block.timestamp <= at + 86400;
        bool oldRound = at != 0 && block.timestamp >= at && updatedAt < at;
        if (inWindow || oldRound) {
            vmx.expectRevert(AgentRegistry.CorporateAction.selector);
            r.priceUsd18(AAPL);
        } else {
            assertTrue(r.priceUsd18(AAPL) > 0, "priced");
        }
    }
}
