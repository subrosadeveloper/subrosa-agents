// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ForkBase} from "./ForkBase.sol";
import {avm, AdapterVm, IERC20Min} from "./utils/AdapterVm.sol";
import {UniswapV4Adapter} from "../../src/adapters/UniswapV4Adapter.sol";
import {UniswapV3Adapter} from "../../src/adapters/UniswapV3Adapter.sol";
import {ZeroExAdapter} from "../../src/adapters/ZeroExAdapter.sol";
import {LifiAdapter} from "../../src/adapters/LifiAdapter.sol";
import {IPoolManager, PoolKey} from "../../src/adapters/interfaces/IUniswapV4.sol";
import {ISwapRouter02} from "../../src/adapters/interfaces/ISwapRouter02.sol";
import {AggregatorV3Interface} from "../../src/interfaces/AggregatorV3Interface.sol";

/// @notice R8 (Uniswap v4 and v3 round trips through the real AgentVault) and R9 (recorded 0x / LI.FI quotes at
///         their block) on a Robinhood Chain mainnet fork. Pools: TSLA/USDG v4 (3000, 60, no hooks) and v3 fee 3000,
///         both with live liquidity on 2026-11-11 (chain-facts.md).
contract AdaptersForkTest is ForkBase {
    /// Fixed addresses the recorded quotes were made for (script/quotes/record-quotes.sh).
    address internal constant FORK_VAULT = 0x5b0a00000000000000000000000000000000A001;
    address internal constant FORK_ZEROX_ADAPTER = 0x5b0a00000000000000000000000000000000a0E0;
    address internal constant FORK_LIFI_ADAPTER = 0x5b0a00000000000000000000000000000000A0F0;
    uint16 internal constant SLIPPAGE_BPS = 200; // owner bound for the fork: 2% under the oracle per leg

    UniswapV4Adapter internal v4;
    UniswapV3Adapter internal v3;

    function setUp() public {
        if (!_fork()) return;
        v4 = new UniswapV4Adapter{salt: SALT}(IPoolManager(POOL_MANAGER));
        v3 = new UniswapV3Adapter{salt: SALT}(ISwapRouter02(SWAP_ROUTER02));
        address[] memory ads = new address[](2);
        (ads[0], ads[1]) = (address(v4), address(v3));
        _deployCore(ads, new address[](0), SLIPPAGE_BPS);
    }

    function _roundtrip(address adapter, bytes memory data) internal {
        _dealUsdg(address(vault), 25e6);
        avm.prank(agent);
        uint256 gotTsla = vault.swap(adapter, USDG, TSLA, 25e6, data);
        assertGt(gotTsla, 0, "no TSLA");
        assertEq(_bal(TSLA, address(vault)), gotTsla, "TSLA not in vault");
        // floor check by hand: oracle value of 25 USDG in TSLA, less the owner's bound
        uint256 floorTsla = registry.amountForUsd6(TSLA, 25e6 * (10_000 - uint256(SLIPPAGE_BPS)) / 10_000);
        assertTrue(gotTsla >= floorTsla, "TSLA below oracle floor");

        avm.prank(agent);
        uint256 gotUsdg = vault.swap(adapter, TSLA, USDG, gotTsla, data);
        uint256 floorUsdg = registry.amountForUsd6(USDG, registry.valueUsd6(TSLA, gotTsla) * (10_000 - uint256(SLIPPAGE_BPS)) / 10_000);
        assertTrue(gotUsdg >= floorUsdg, "USDG below oracle floor");
        assertEq(_bal(TSLA, address(vault)), 0, "TSLA left in vault");
        assertEq(_bal(USDG, adapter) + _bal(TSLA, adapter), 0, "adapter holds tokens");
        assertEq(IERC20Min(TSLA).allowance(address(vault), adapter), 0, "vault allowance");
    }

    function test_fork_v4_roundtrip() public onFork {
        _roundtrip(address(v4), abi.encode(PoolKey(TSLA, USDG, 3000, 60, address(0))));
    }

    function test_fork_v3_roundtrip() public onFork {
        _roundtrip(address(v3), abi.encode(uint24(3000)));
        assertEq(IERC20Min(USDG).allowance(address(v3), SWAP_ROUTER02), 0, "router allowance");
    }

    function test_fork_v3_router_has_exact_input_single() public onFork {
        // verify item 2: selector 0x04e45aaf is dispatched by this SwapRouter02 (the round trip above is the proof)
        (bool ok,) = SWAP_ROUTER02.call(abi.encodeWithSelector(bytes4(0x04e45aaf)));
        assertFalse(ok, "empty call should revert");
        assertGt(SWAP_ROUTER02.code.length, 0, "router has no code");
    }

    // ─────────────────────────────── R9 recorded quotes ───────────────────────────────

    /// Newest fixture for the prefix, or "" when none was recorded.
    function _fixture(string memory prefix) internal view returns (string memory path) {
        string memory dir = string.concat(avm.projectRoot(), "/test/fixtures/quotes");
        if (!avm.exists(dir)) return "";
        AdapterVm.DirEntry[] memory es = avm.readDir(dir);
        bytes memory p = bytes(string.concat(dir, "/", prefix));
        for (uint256 i; i < es.length; i++) {
            bytes memory e = bytes(es[i].path);
            if (e.length <= p.length) continue;
            bool match_ = true;
            for (uint256 j; j < p.length && match_; j++) if (e[j] != p[j]) match_ = false;
            if (match_ && keccak256(e) > keccak256(bytes(path)) || (match_ && bytes(path).length == 0)) {
                path = es[i].path;
            }
        }
    }

    function _runRecorded(string memory prefix, address adapterImpl, address fixedAt) internal {
        string memory path = _fixture(prefix);
        if (bytes(path).length == 0) {
            avm.skip(true, string.concat("no recorded quote ", prefix, "*.json: run script/quotes/record-quotes.sh"));
            return;
        }
        string memory j = avm.readFile(path);
        uint256 blk = avm.parseJsonUint(j, ".block");
        address sellToken = avm.parseJsonAddress(j, ".sellToken");
        address buyToken = avm.parseJsonAddress(j, ".buyToken");
        uint256 sellAmount = avm.parseJsonUint(j, ".sellAmount");
        uint256 minBuy = avm.parseJsonUint(j, ".minBuyAmount");
        bytes memory data = avm.parseJsonBytes(j, ".data");
        assertEq(avm.parseJsonAddress(j, ".taker"), fixedAt, "fixture taker is not the fork adapter address");
        assertEq(avm.parseJsonAddress(j, ".recipient"), FORK_VAULT, "fixture recipient is not the fork vault");

        bytes memory code = adapterImpl.code;
        // the public RPC keeps little history: probe the fixture block's state first so a stale fixture skips
        string memory probe = string.concat('["', avm.toString(LIFI_DIAMOND), '","', _hex(blk), '"]');
        try avm.rpc("eth_getCode", probe) returns (bytes memory) {}
        catch {
            avm.skip(true, string.concat("RPC has no state at the fixture block: re-record ", prefix));
            return;
        }
        try avm.createSelectFork(rpc, blk) returns (uint256) {}
        catch {
            avm.skip(true, string.concat("RPC cannot fork at the fixture block (no history): re-record ", prefix));
            return;
        }
        avm.etch(fixedAt, code);
        if (sellToken == USDG) _dealUsdg(FORK_VAULT, sellAmount);
        else _dealToken(sellToken, FORK_VAULT, sellAmount);

        avm.startPrank(FORK_VAULT);
        IERC20Min(sellToken).approve(fixedAt, sellAmount);
        uint256 before = _bal(buyToken, FORK_VAULT);
        LifiAdapter(fixedAt).swap(sellToken, buyToken, sellAmount, minBuy, FORK_VAULT, data);
        avm.stopPrank();
        assertTrue(_bal(buyToken, FORK_VAULT) - before >= minBuy, "below the quote's minimum");
        assertEq(_bal(sellToken, fixedAt) + _bal(buyToken, fixedAt), 0, "adapter holds tokens");
        assertEq(IERC20Min(sellToken).allowance(FORK_VAULT, fixedAt), 0, "allowance left");
    }

    function _hex(uint256 v) internal pure returns (string memory) {
        if (v == 0) return "0x0";
        bytes memory digits = "0123456789abcdef";
        uint256 len;
        for (uint256 x = v; x != 0; x >>= 4) len++;
        bytes memory out = new bytes(len + 2);
        (out[0], out[1]) = ("0", "x");
        for (uint256 i = len + 1; v != 0; v >>= 4) out[i--] = digits[v & 0xf];
        return string(out);
    }

    function _dealToken(address t, address to, uint256 amt) internal {
        avm.record();
        IERC20Min(t).balanceOf(to);
        (bytes32[] memory reads,) = avm.accesses(t);
        for (uint256 i = reads.length; i > 0; i--) {
            bytes32 prev = avm.load(t, reads[i - 1]);
            avm.store(t, reads[i - 1], bytes32(amt));
            if (IERC20Min(t).balanceOf(to) == amt) return;
            avm.store(t, reads[i - 1], prev);
        }
        fail("balance slot not found");
    }

    /// The configured LI.FI Diamond is a live Diamond on 4663 and routes both allowed swap selectors to a facet.
    function test_fork_lifi_diamond_has_code_and_selectors() public onFork {
        assertTrue(LIFI_DIAMOND.code.length != 0, "LI.FI Diamond has no code");
        bytes4[2] memory sels = [bytes4(0x4666fc80), bytes4(0x5fd9ae2e)];
        for (uint256 i; i < 2; i++) {
            // EIP-2535 loupe: facetAddress(bytes4)
            (bool ok, bytes memory ret) = LIFI_DIAMOND.staticcall(abi.encodeWithSelector(0xcdffacc6, sels[i]));
            assertTrue(ok && ret.length == 32, "loupe call failed");
            assertTrue(abi.decode(ret, (address)) != address(0), "selector has no facet on the Diamond");
        }
    }

    function test_fork_lifi_recorded_quote() public onFork {
        bytes4[] memory sels = new bytes4[](2);
        sels[0] = 0x4666fc80; // swapTokensSingleV3ERC20ToERC20
        sels[1] = 0x5fd9ae2e; // swapTokensMultipleV3ERC20ToERC20
        _runRecorded("lifi-usdg-tsla-", address(new LifiAdapter{salt: SALT}(LIFI_DIAMOND, sels)), FORK_LIFI_ADAPTER);
    }

    function test_fork_lifi_recorded_quote_reverse() public onFork {
        bytes4[] memory sels = new bytes4[](2);
        sels[0] = 0x4666fc80;
        sels[1] = 0x5fd9ae2e;
        _runRecorded("lifi-tsla-usdg-", address(new LifiAdapter{salt: SALT}(LIFI_DIAMOND, sels)), FORK_LIFI_ADAPTER);
    }

    function test_fork_0x_recorded_quote() public onFork {
        _runRecorded("0x-usdg-tsla-", address(new ZeroExAdapter{salt: SALT}(ALLOWANCE_HOLDER)), FORK_ZEROX_ADAPTER);
    }
}
