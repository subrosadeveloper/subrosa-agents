// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AgentFixture} from "./utils/AgentFixture.sol";
import {AgentRegistry} from "../src/AgentRegistry.sol";
import {Asset} from "../src/libraries/AgentTypes.sol";
import {IPyth} from "../src/interfaces/IPyth.sol";
import {PythPriceSource} from "../src/prices/PythPriceSource.sol";

/// @notice Pyth contract double: one stored price per id.
contract MockPyth is IPyth {
    mapping(bytes32 => Price) internal _p;

    function set(bytes32 id, int64 price, uint64 conf, int32 expo, uint256 publishTime) external {
        _p[id] = Price(price, conf, expo, publishTime);
    }

    function getPriceUnsafe(bytes32 id) external view returns (Price memory) {
        return _p[id];
    }
}

contract PythPriceSourceTest is AgentFixture {
    bytes32 internal constant ID = keccak256("HYPE/USD");
    address internal constant TOK = address(0x4E9E);
    MockPyth internal pyth;
    PythPriceSource internal src;

    function setUp() public override {
        super.setUp();
        pyth = new MockPyth();
        src = _source(TOK, ID, 1 hours, 100);
        pyth.set(ID, 2_500_000_000, 1_000_000, -8, block.timestamp); // $25.00 +- $0.01
    }

    function _source(address t, bytes32 id, uint32 stale, uint16 conf) internal returns (PythPriceSource) {
        address[] memory ts = new address[](1);
        ts[0] = t;
        PythPriceSource.Feed[] memory fs = new PythPriceSource.Feed[](1);
        fs[0] = PythPriceSource.Feed(id, stale, conf);
        return new PythPriceSource(IPyth(address(pyth)), ts, fs);
    }

    function test_prices_with_18_decimals() public {
        assertEq(src.priceUsd18(TOK), 25e18, "-8 expo");
        pyth.set(ID, 25, 0, 0, block.timestamp);
        assertEq(src.priceUsd18(TOK), 25e18, "0 expo");
        pyth.set(ID, 25e17, 0, -17, block.timestamp);
        assertEq(src.priceUsd18(TOK), 25e18, "-17 expo");
        pyth.set(ID, 2e18, 0, -18, block.timestamp);
        assertEq(src.priceUsd18(TOK), 2e18, "-18 expo, the lowest accepted");
    }

    function test_refuses_non_positive() public {
        pyth.set(ID, 0, 0, -8, block.timestamp);
        vm.expectRevert(PythPriceSource.BadPrice.selector);
        src.priceUsd18(TOK);
        pyth.set(ID, -1, 0, -8, block.timestamp);
        vm.expectRevert(PythPriceSource.BadPrice.selector);
        src.priceUsd18(TOK);
    }

    function test_refuses_stale_and_future() public {
        pyth.set(ID, 2_500_000_000, 0, -8, block.timestamp - 1 hours);
        assertEq(src.priceUsd18(TOK), 25e18, "the last fresh second");
        pyth.set(ID, 2_500_000_000, 0, -8, block.timestamp - 1 hours - 1);
        vm.expectRevert(PythPriceSource.Stale.selector);
        src.priceUsd18(TOK);
        pyth.set(ID, 2_500_000_000, 0, -8, block.timestamp + 1);
        vm.expectRevert(PythPriceSource.Stale.selector);
        src.priceUsd18(TOK);
    }

    function test_refuses_wide_confidence() public {
        pyth.set(ID, 2_500_000_000, 25_000_000, -8, block.timestamp); // exactly 1%: accepted
        assertEq(src.priceUsd18(TOK), 25e18, "1% band");
        pyth.set(ID, 2_500_000_000, 25_000_001, -8, block.timestamp);
        vm.expectRevert(PythPriceSource.Uncertain.selector);
        src.priceUsd18(TOK);
    }

    function test_refuses_odd_exponents() public {
        pyth.set(ID, 25, 0, 1, block.timestamp);
        vm.expectRevert(PythPriceSource.BadExpo.selector);
        src.priceUsd18(TOK);
        pyth.set(ID, 25, 0, -19, block.timestamp);
        vm.expectRevert(PythPriceSource.BadExpo.selector);
        src.priceUsd18(TOK);
    }

    function test_unknown_token() public {
        vm.expectRevert(PythPriceSource.UnknownToken.selector);
        src.priceUsd18(address(0xBEEF));
    }

    function test_constructor_refuses_bad_config() public {
        vm.expectRevert(PythPriceSource.BadConfig.selector);
        _source(address(0), ID, 1 hours, 100);
        vm.expectRevert(PythPriceSource.BadConfig.selector);
        _source(TOK, bytes32(0), 1 hours, 100);
        vm.expectRevert(PythPriceSource.BadConfig.selector);
        _source(TOK, ID, 0, 100);
        vm.expectRevert(PythPriceSource.BadConfig.selector);
        _source(TOK, ID, 1 hours, 0);
        vm.expectRevert(PythPriceSource.BadConfig.selector);
        _source(TOK, ID, 1 hours, 10_001);
        address[] memory ts = new address[](2);
        (ts[0], ts[1]) = (TOK, TOK);
        PythPriceSource.Feed[] memory fs = new PythPriceSource.Feed[](2);
        fs[0] = PythPriceSource.Feed(ID, 1 hours, 100);
        fs[1] = PythPriceSource.Feed(ID, 1 hours, 100);
        vm.expectRevert(PythPriceSource.BadConfig.selector);
        new PythPriceSource(IPyth(address(pyth)), ts, fs); // one feed per token
        vm.expectRevert(PythPriceSource.BadConfig.selector);
        new PythPriceSource(IPyth(address(0)), new address[](0), new PythPriceSource.Feed[](0));
        PythPriceSource.Feed memory f = src.feedOf(TOK);
        assertEq(f.id, ID, "feed stored");
    }

    /// Behind the registry: listed through the timelock, priced, and its refusals stop the vault's swaps.
    function test_registry_prices_through_the_source_after_the_timelock() public {
        PythPriceSource s2 = _source(address(nvda), ID, 1 hours, 100);
        vm.prank(safe);
        registry.queueAsset(address(nvda), Asset(true, false, 18, address(s2)));
        assertEq(registry.priceUsd18(address(nvda)), 200e18, "old source until the delay passes");
        vm.warp(block.timestamp + 1 days);
        registry.applyAsset(address(nvda));
        pyth.set(ID, 2_500_000_000, 0, -8, block.timestamp);
        assertEq(registry.priceUsd18(address(nvda)), 25e18, "priced by Pyth");
        vm.warp(block.timestamp + 1 hours + 1);
        vm.prank(agent);
        vm.expectRevert(PythPriceSource.Stale.selector);
        vault.swap(address(adapter), address(usdc), address(nvda), 1e6, "");
    }
}
