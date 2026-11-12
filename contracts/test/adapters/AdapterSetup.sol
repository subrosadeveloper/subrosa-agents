// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AgentFixture} from "../utils/AgentFixture.sol";
import {UniswapV4Adapter} from "../../src/adapters/UniswapV4Adapter.sol";
import {UniswapV3Adapter} from "../../src/adapters/UniswapV3Adapter.sol";
import {ZeroExAdapter} from "../../src/adapters/ZeroExAdapter.sol";
import {LifiAdapter} from "../../src/adapters/LifiAdapter.sol";
import {IPoolManager, PoolKey} from "../../src/adapters/interfaces/IUniswapV4.sol";
import {ISwapRouter02} from "../../src/adapters/interfaces/ISwapRouter02.sol";
import {
    MockPoolManager,
    MockRouter02,
    MockSettler,
    MockAllowanceHolder,
    MockDiamond,
    LifiSwapData
} from "./utils/AdapterMocks.sol";

/// @notice AgentFixture plus the four real adapters wired to local venue doubles and listed in the real registry.
abstract contract AdapterSetup is AgentFixture {
    bytes4 internal constant LIFI_SINGLE = 0x4666fc80; // swapTokensSingleV3ERC20ToERC20
    bytes4 internal constant LIFI_MULTI = 0x5fd9ae2e; //  swapTokensMultipleV3ERC20ToERC20
    bytes4 internal constant LIFI_BRIDGE = 0xa1f1ce43; // startBridgeTokensViaAcrossV4 (live Diamond facet)

    MockPoolManager internal pm;
    MockRouter02 internal router;
    MockSettler internal settler;
    MockAllowanceHolder internal ah;
    MockDiamond internal diamond;

    UniswapV4Adapter internal v4;
    UniswapV3Adapter internal v3;
    ZeroExAdapter internal zx;
    LifiAdapter internal lifi;

    function setUp() public virtual override {
        super.setUp();
        pm = new MockPoolManager();
        router = new MockRouter02();
        settler = new MockSettler();
        ah = new MockAllowanceHolder();
        diamond = new MockDiamond();
        v4 = new UniswapV4Adapter(IPoolManager(address(pm)));
        v3 = new UniswapV3Adapter(ISwapRouter02(address(router)));
        zx = new ZeroExAdapter(address(ah));
        bytes4[] memory sels = new bytes4[](2);
        sels[0] = LIFI_SINGLE;
        sels[1] = LIFI_MULTI;
        lifi = new LifiAdapter(address(diamond), sels);

        address[4] memory venues = [address(pm), address(router), address(settler), address(diamond)];
        for (uint256 i; i < 4; i++) {
            usdg.mint(venues[i], 1_000_000e6);
            tsla.mint(venues[i], 10_000e18);
            _setRate(venues[i], address(usdg), address(tsla), 25e26); //  $400 TSLA
            _setRate(venues[i], address(tsla), address(usdg), 400e6);
        }

        settler.sync(address(usdg));
        settler.sync(address(tsla));

        vm.startPrank(safe);
        registry.queueAdapter(address(v4));
        registry.queueAdapter(address(v3));
        registry.queueAdapter(address(zx));
        registry.queueAdapter(address(lifi));
        vm.stopPrank();
        vm.warp(block.timestamp + 1 days);
        registry.applyAdapter(address(v4));
        registry.applyAdapter(address(v3));
        registry.applyAdapter(address(zx));
        registry.applyAdapter(address(lifi));
        nvdaFeed.pushNow(200e8);
        tslaFeed.pushNow(400e8);
    }

    function _setRate(address venue, address a, address b, uint256 r) internal {
        MockPoolManager(venue).setRate(a, b, r); // all doubles share Moded.setRate
    }

    function _setMode(address venue, uint8 m) internal {
        (bool ok,) = venue.call(abi.encodeWithSignature("setMode(uint8)", m));
        require(ok, "setMode");
    }

    function _key(address a, address b, uint24 fee, int24 ts, address hooks) internal pure returns (PoolKey memory k) {
        (address c0, address c1) = a < b ? (a, b) : (b, a);
        k = PoolKey(c0, c1, fee, ts, hooks);
    }

    function _v4Data(address a, address b) internal pure returns (bytes memory) {
        return abi.encode(_key(a, b, 3000, 60, address(0)));
    }

    function _zxData(address tin, address tout, uint256 amount, address recipient) internal view returns (bytes memory) {
        return abi.encodeWithSelector(
            bytes4(0x2213bc0b),
            address(settler),
            tin,
            amount,
            address(settler),
            abi.encodeCall(MockSettler.fill, (tin, tout, recipient))
        );
    }

    function _lifiData(address tin, address tout, uint256 amount, address receiver) internal view returns (bytes memory) {
        return abi.encodeCall(
            MockDiamond.swapTokensSingleV3ERC20ToERC20,
            (bytes32(0), "subrosa", "", receiver, 0, LifiSwapData(address(diamond), address(diamond), tin, tout, amount, "", false))
        );
    }
}
