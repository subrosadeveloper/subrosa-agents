// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {TestBase} from "../utils/TestBase.sol";
import {avm, IERC20Min} from "./utils/AdapterVm.sol";
import {AgentRegistry} from "../../src/AgentRegistry.sol";
import {AgentVault} from "../../src/AgentVault.sol";
import {AgentVaultFactory} from "../../src/AgentVaultFactory.sol";
import {Policy, Asset} from "../../src/libraries/AgentTypes.sol";
import {AggregatorV3Interface} from "../../src/interfaces/AggregatorV3Interface.sol";

/// @notice Real Robinhood Chain (4663) fork with the real registry/factory/vault listing real USDG, TSLA and SPY with
///         their Chainlink PROXY feeds. Skips without RHC_RPC_URL. Addresses: docs/research/chain-facts.md.
abstract contract ForkBase is TestBase {
    address internal constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address internal constant TSLA = 0x322F0929c4625eD5bAd873c95208D54E1c003b2d;
    address internal constant SPY = 0x117cc2133c37B721F49dE2A7a74833232B3B4C0C;
    address internal constant TSLA_FEED = 0x4A1166a659A55625345e9515b32adECea5547C38; // "RHTSLA / USD"
    address internal constant SPY_FEED = 0x319724394D3A0e3669269846abE664Cd621f9f6A; //  "RHSPY / USD"
    address internal constant POOL_MANAGER = 0x8366a39CC670B4001A1121B8F6A443A643e40951;
    address internal constant SWAP_ROUTER02 = 0xCaf681a66D020601342297493863E78C959E5cb2;
    address internal constant ARCUS_BRIDGE = 0x14b107CF534239c59571B066cB6497a321Da897C;
    address internal constant LIGHTER = 0x94bAB9693Ba2f6358507eFfcbd372b0660AFfF9d;
    address internal constant ALLOWANCE_HOLDER = 0x0000000000001fF3684f28c67538d4D072C22734;
    address internal constant LIFI_DIAMOND = 0xB477751B76CF82d00a686A1232f5fCD772414Af3;
    uint256 internal constant USDG_BALANCE_SLOT = 1;
    uint32 internal constant MAX_STALE = 26 hours;
    /// CREATE2 salt for everything the fork suites deploy: nonce-based test addresses collide with live contracts.
    bytes32 internal constant SALT = keccak256("subrosa-05-fork");

    address internal safe = address(0x5AFE);
    address internal agent = address(0xA6E7);
    uint256 internal ownerPk = 0x0B0E5;
    address internal owner;
    AgentRegistry internal registry;
    AgentVaultFactory internal factory;
    AgentVault internal vault;
    bool internal forked;
    string internal rpc;

    modifier onFork() {
        if (!forked) {
            avm.skip(true, "RHC_RPC_URL not set");
            return;
        }
        _;
    }

    function _fork() internal returns (bool) {
        rpc = avm.envOr("RHC_RPC_URL", string(""));
        if (bytes(rpc).length == 0) return false;
        avm.createSelectFork(rpc);
        forked = true;
        assertEq(block.chainid, 4663, "fork is not Robinhood Chain mainnet");
        owner = avm.addr(ownerPk);
        return true;
    }

    /// Lists USDG, TSLA, SPY, the given adapters and venues (queue, wait the delay, apply), then opens a vault.
    function _deployCore(address[] memory adapters, address[] memory venues, uint16 slippageBps) internal {
        // weekend: price at the feeds' last update instead of failing as stale
        uint256 newest;
        address[2] memory feeds = [TSLA_FEED, SPY_FEED];
        for (uint256 i; i < 2; i++) {
            (,,, uint256 u,) = AggregatorV3Interface(feeds[i]).latestRoundData();
            if (u > newest) newest = u;
        }
        uint256 oldest = newest;
        for (uint256 i; i < 2; i++) {
            (,,, uint256 u,) = AggregatorV3Interface(feeds[i]).latestRoundData();
            if (u < oldest) oldest = u;
        }
        if (block.timestamp - oldest > MAX_STALE) avm.warp(newest + 60);

        uint256 t0 = block.timestamp;
        registry = new AgentRegistry{salt: SALT}(safe, 1 days);
        avm.startPrank(safe);
        registry.queueAsset(USDG, Asset(true, true, false, false, 6, 0, 0, address(0)));
        registry.queueAsset(TSLA, Asset(true, false, true, true, 18, MAX_STALE, 1 days, TSLA_FEED));
        registry.queueAsset(SPY, Asset(true, false, true, true, 18, MAX_STALE, 1 days, SPY_FEED));
        for (uint256 i; i < adapters.length; i++) registry.queueAdapter(adapters[i]);
        for (uint256 i; i < venues.length; i++) registry.queueVenue(venues[i]);
        avm.stopPrank();
        avm.warp(t0 + 1 days);
        registry.applyAsset(USDG);
        registry.applyAsset(TSLA);
        registry.applyAsset(SPY);
        for (uint256 i; i < adapters.length; i++) registry.applyAdapter(adapters[i]);
        for (uint256 i; i < venues.length; i++) registry.applyVenue(venues[i]);
        avm.warp(t0);

        factory = new AgentVaultFactory{salt: SALT}(registry);
        avm.prank(owner);
        vault = AgentVault(
            factory.open(keccak256("fork-05"), Policy(agent, uint64(t0 + 30 days), 10_000e6, 5_000e6, slippageBps))
        );
    }

    /// @dev The factory address `_deployCore` will produce (CREATE2 from this test, registry first), so gateways
    ///      can be built before the core exists, bound to the factory that will open the vault.
    function _predictFactory() internal view returns (address) {
        address reg = _create2(abi.encodePacked(type(AgentRegistry).creationCode, abi.encode(safe, uint64(1 days))));
        return _create2(abi.encodePacked(type(AgentVaultFactory).creationCode, abi.encode(reg)));
    }

    function _create2(bytes memory init) private view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), SALT, keccak256(init))))));
    }

    function _dealUsdg(address to, uint256 amount) internal {
        avm.store(USDG, keccak256(abi.encode(to, USDG_BALANCE_SLOT)), bytes32(amount));
        assertEq(IERC20Min(USDG).balanceOf(to), amount, "USDG balance slot is not 1 any more");
    }

    function _bal(address t, address who) internal view returns (uint256) {
        return IERC20Min(t).balanceOf(who);
    }
}
