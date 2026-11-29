// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {TestBase} from "./TestBase.sol";
import {AgentRegistry} from "../../src/AgentRegistry.sol";
import {AgentVault} from "../../src/AgentVault.sol";
import {AgentVaultFactory} from "../../src/AgentVaultFactory.sol";
import {ReceiptBoard} from "../../src/ReceiptBoard.sol";
import {Policy, Asset} from "../../src/libraries/AgentTypes.sol";
import {MockUSDC} from "../../src/mocks/MockUSDC.sol";
import {MockERC20} from "../../src/mocks/MockERC20.sol";
import {MockPriceSource} from "../../src/mocks/MockPriceSource.sol";
import {MockSwapAdapter} from "../../src/mocks/MockSwapAdapter.sol";
import {MockVenueGateway} from "../../src/mocks/MockVenueGateway.sol";

abstract contract AgentFixture is TestBase {
    uint256 internal constant T0 = 1_794_236_400; // Mon 2026-11-09 15:00 UTC (10:00 ET)

    address internal safe = address(0x5AFE);
    address internal agent = address(0xA6E7);
    address internal relayer = address(0x7E1A);
    address internal attacker = address(0xBAD);
    uint256 internal ownerPk = 0x0B0E;
    address internal owner;

    AgentRegistry internal registry;
    AgentVaultFactory internal factory;
    MockUSDC internal usdc;
    MockERC20 internal nvda; // a priced 18-decimal token (named for its test price, not a stock)
    MockERC20 internal tsla;
    MockPriceSource internal nvdaFeed; // its price source, 26 hours staleness bound
    MockPriceSource internal tslaFeed;
    MockSwapAdapter internal adapter;
    MockVenueGateway internal venue;
    AgentVault internal vault;

    bytes32 internal constant SALT = keccak256("strategy-1");
    bytes32 internal constant ACCT = bytes32(uint256(uint160(0x0B0E0B0E)));

    function setUp() public virtual {
        vm.warp(T0);
        owner = vm.addr(ownerPk);
        usdc = new MockUSDC();
        nvda = new MockERC20("NVDA", "NVDA", 18);
        tsla = new MockERC20("TSLA", "TSLA", 18);
        nvdaFeed = new MockPriceSource("NVDA / USD", 26 hours);
        tslaFeed = new MockPriceSource("TSLA / USD", 26 hours);
        nvdaFeed.pushNow(200e8);
        tslaFeed.pushNow(400e8);
        adapter = new MockSwapAdapter();
        venue = new MockVenueGateway();

        registry = new AgentRegistry(safe, 1 days);
        vm.startPrank(safe);
        registry.queueAsset(address(usdc), Asset(true, true, 6, address(0)));
        registry.queueAsset(address(nvda), Asset(true, false, 18, address(nvdaFeed)));
        registry.queueAsset(address(tsla), Asset(true, false, 18, address(tslaFeed)));
        registry.queueAdapter(address(adapter));
        registry.queueVenue(address(venue));
        vm.stopPrank();
        vm.warp(T0 + 1 days);
        registry.applyAsset(address(usdc));
        registry.applyAsset(address(nvda));
        registry.applyAsset(address(tsla));
        registry.applyAdapter(address(adapter));
        registry.applyVenue(address(venue));
        nvdaFeed.pushNow(200e8);
        tslaFeed.pushNow(400e8);

        factory = new AgentVaultFactory(registry);
        vm.prank(owner);
        vault = AgentVault(factory.open(SALT, _policy()));

        // adapter inventory + rates: $200 NVDA, $400 TSLA (raw-unit rates)
        usdc.mint(address(adapter), 1_000_000e6);
        nvda.mint(address(adapter), 10_000e18);
        tsla.mint(address(adapter), 10_000e18);
        adapter.setRate(address(usdc), address(nvda), 5e27); //  1e6 USDC -> 0.005e18 NVDA
        adapter.setRate(address(nvda), address(usdc), 200e6); // 1e18 NVDA -> 200e6 USDC
        adapter.setRate(address(usdc), address(tsla), 25e26); // 1e6 USDC -> 0.0025e18 TSLA
        usdc.mint(address(vault), 20_000e6);
    }

    function _policy() internal view returns (Policy memory) {
        return Policy(agent, uint64(block.timestamp + 30 days), 10_000e6, 5_000e6, 100);
    }

    function _sig(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }
}
