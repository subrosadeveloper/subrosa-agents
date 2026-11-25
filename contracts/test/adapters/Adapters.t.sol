// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AdapterSetup} from "./AdapterSetup.sol";
import {avm} from "./utils/AdapterVm.sol";
import {AgentVault} from "../../src/AgentVault.sol";
import {UniswapV4Adapter} from "../../src/adapters/UniswapV4Adapter.sol";
import {UniswapV3Adapter} from "../../src/adapters/UniswapV3Adapter.sol";
import {ZeroExAdapter} from "../../src/adapters/ZeroExAdapter.sol";
import {LifiAdapter} from "../../src/adapters/LifiAdapter.sol";
import {PoolKey} from "../../src/adapters/interfaces/IUniswapV4.sol";
import {MockDiamond} from "./utils/AdapterMocks.sol";

/// @notice Rules R2-R7 and R12 of todo 05 plus the amount fuzz, on local doubles of each venue.
contract AdaptersTest is AdapterSetup {
    uint8 internal constant HONEST = 0;
    uint8 internal constant PARTIAL = 1;
    uint8 internal constant STEAL = 2;
    uint8 internal constant FAIL = 3;

    // ─────────────────────────────── helpers ───────────────────────────────

    function _vaultSwap(address a, uint256 amt, bytes memory data) internal returns (uint256) {
        vm.prank(agent);
        return vault.swap(a, address(usdg), address(tsla), amt, data);
    }

    function _holdsNothing(address a) internal view {
        assertEq(usdg.balanceOf(a), 0, "adapter holds USDG");
        assertEq(tsla.balanceOf(a), 0, "adapter holds TSLA");
    }

    // ─────────────────────────────── R2 approvals ───────────────────────────────

    function test_v4_approval_zero_after_swap() public {
        _vaultSwap(address(v4), 1_000e6, _v4Data(address(usdg), address(tsla)));
        assertEq(usdg.allowance(address(v4), address(pm)), 0, "v4 allowance");
        assertEq(usdg.allowance(address(vault), address(v4)), 0, "vault allowance");
        _holdsNothing(address(v4));
    }

    function test_v3_approval_zero_after_swap() public {
        _vaultSwap(address(v3), 1_000e6, abi.encode(uint24(3000)));
        assertEq(usdg.allowance(address(v3), address(router)), 0, "v3 allowance");
        _holdsNothing(address(v3));
    }

    function test_0x_approval_zero_after_swap() public {
        _vaultSwap(address(zx), 1_000e6, _zxData(address(usdg), address(tsla), 1_000e6, address(zx)));
        assertEq(usdg.allowance(address(zx), address(ah)), 0, "0x allowance");
        _holdsNothing(address(zx));
    }

    function test_lifi_approval_zero_after_swap() public {
        _vaultSwap(address(lifi), 1_000e6, _lifiData(address(usdg), address(tsla), 1_000e6, address(vault)));
        assertEq(usdg.allowance(address(lifi), address(diamond)), 0, "lifi allowance");
        _holdsNothing(address(lifi));
    }

    function test_partial_fills_refund_the_vault() public {
        address[4] memory ads = [address(v4), address(v3), address(zx), address(lifi)];
        address[4] memory ven = [address(pm), address(router), address(ah), address(diamond)];
        for (uint256 i; i < 4; i++) {
            _setMode(ven[i], PARTIAL);
            uint256 before = usdg.balanceOf(address(vault));
            bytes memory d = i == 0
                ? _v4Data(address(usdg), address(tsla))
                : i == 1
                    ? abi.encode(uint24(3000))
                    : i == 2
                        ? _zxData(address(usdg), address(tsla), 1_000e6, address(ads[i]))
                        : _lifiData(address(usdg), address(tsla), 1_000e6, address(vault));
            // half the input at a fair price is below the floor for the full amount: the vault swap reverts
            // (the adapter's or venue's own minimum check, or the vault's Slippage), nothing moves
            vm.prank(agent);
            vm.expectRevert();
            vault.swap(ads[i], address(usdg), address(tsla), 1_000e6, d);
            assertEq(usdg.balanceOf(address(vault)), before, "partial changed vault");
            // the adapter itself, called directly, refunds the unspent half to its caller
            usdg.mint(address(this), 1_000e6);
            usdg.approve(ads[i], 1_000e6);
            if (i == 3) d = _lifiData(address(usdg), address(tsla), 1_000e6, address(this));
            UniswapV3Adapter(ads[i]).swap(address(usdg), address(tsla), 1_000e6, 0, address(this), d);
            assertEq(usdg.balanceOf(address(this)), 500e6, "unspent half not refunded");
            usdg.transfer(address(1), 500e6);
            _holdsNothing(ads[i]);
        }
    }

    // ─────────────────────────────── R3 v4 pools ───────────────────────────────

    function test_v4_rejects_hooked_pool() public {
        bytes memory d = abi.encode(_key(address(usdg), address(tsla), 3000, 60, address(0x4444)));
        vm.prank(agent);
        vm.expectRevert(UniswapV4Adapter.PoolNotAllowed.selector);
        vault.swap(address(v4), address(usdg), address(tsla), 100e6, d);
    }

    function test_v4_rejects_dynamic_fee() public {
        PoolKey memory k = _key(address(usdg), address(tsla), 0x800000, 60, address(0));
        assertFalse(v4.poolAllowed(k), "dynamic fee allowed");
        k.fee = 0x800000 | 3000;
        assertFalse(v4.poolAllowed(k), "flagged 3000 allowed");
        vm.prank(agent);
        vm.expectRevert(UniswapV4Adapter.PoolNotAllowed.selector);
        vault.swap(address(v4), address(usdg), address(tsla), 100e6, abi.encode(k));
    }

    function test_v4_pool_set_is_exactly_the_four_standard_pairs() public view {
        uint24[4] memory fees = [uint24(100), 500, 3000, 10_000];
        int24[4] memory ts = [int24(1), 10, 60, 200];
        for (uint256 i; i < 4; i++) {
            for (uint256 j; j < 4; j++) {
                bool ok = v4.poolAllowed(_key(address(usdg), address(tsla), fees[i], ts[j], address(0)));
                assertEq(ok, i == j, "fee/tickSpacing pair");
            }
        }
        assertFalse(v4.poolAllowed(PoolKey(address(0), address(tsla), 3000, 60, address(0))), "native ETH allowed");
        PoolKey memory k = _key(address(usdg), address(tsla), 3000, 60, address(0));
        (k.currency0, k.currency1) = (k.currency1, k.currency0);
        assertFalse(v4.poolAllowed(k), "unsorted currencies allowed");
    }

    function test_v4_rejects_wrong_pair() public {
        bytes memory d = _v4Data(address(usdg), address(nvda));
        vm.prank(agent);
        vm.expectRevert(UniswapV4Adapter.TokenMismatch.selector);
        vault.swap(address(v4), address(usdg), address(tsla), 100e6, d);
    }

    function test_v4_callback_only_pm() public {
        bytes memory raw = abi.encode(_key(address(usdg), address(tsla), 3000, 60, address(0)), true, 1e6, 0, attacker);
        vm.prank(attacker);
        vm.expectRevert(UniswapV4Adapter.NotPoolManager.selector);
        v4.unlockCallback(raw);
        vm.expectRevert(UniswapV4Adapter.NotPoolManager.selector);
        v4.unlockCallback(raw);
    }

    // ─────────────────────────────── R4 v3 ───────────────────────────────

    function test_v3_min_out_is_vaults() public {
        uint256 amt = 1_000e6;
        uint256 expectedMin = (amt * 25e26 / 1e18) * 9_900 / 10_000; // oracle value less the owner's 1%
        _vaultSwap(address(v3), amt, abi.encode(uint24(3000)));
        assertEq(router.lastRecipient(), address(vault), "recipient is not the vault");
        assertEq(router.lastMin(), expectedMin, "amountOutMinimum is not the vault's minOut");
        // data can only carry the fee: a longer payload (e.g. a smuggled minimum or recipient) is refused
        vm.prank(agent);
        vm.expectRevert(UniswapV3Adapter.FeeNotAllowed.selector);
        vault.swap(address(v3), address(usdg), address(tsla), amt, abi.encode(uint24(3000), uint256(0), attacker));
    }

    function test_v3_fee_set() public {
        uint24[5] memory bad = [uint24(0), 1, 250, 2500, 100_000];
        for (uint256 i; i < 5; i++) {
            vm.prank(agent);
            vm.expectRevert(UniswapV3Adapter.FeeNotAllowed.selector);
            vault.swap(address(v3), address(usdg), address(tsla), 100e6, abi.encode(bad[i]));
        }
        uint24[4] memory good = [uint24(100), 500, 3000, 10_000];
        for (uint256 i; i < 4; i++) {
            _vaultSwap(address(v3), 100e6, abi.encode(good[i]));
        }
    }

    // ─────────────────────────────── R5 0x ───────────────────────────────

    function test_0x_rejects_wrong_selector() public {
        bytes memory d = _zxData(address(usdg), address(tsla), 100e6, address(zx));
        d[0] = 0x12;
        vm.prank(agent);
        vm.expectRevert(ZeroExAdapter.WrongSelector.selector);
        vault.swap(address(zx), address(usdg), address(tsla), 100e6, d);
    }

    function test_0x_rejects_token_mismatch() public {
        bytes memory d = _zxData(address(nvda), address(tsla), 100e6, address(zx));
        vm.prank(agent);
        vm.expectRevert(ZeroExAdapter.TokenMismatch.selector);
        vault.swap(address(zx), address(usdg), address(tsla), 100e6, d);
    }

    function test_0x_rejects_overpull() public {
        bytes memory d = _zxData(address(usdg), address(tsla), 100e6 + 1, address(zx));
        vm.prank(agent);
        vm.expectRevert(ZeroExAdapter.OverPull.selector);
        vault.swap(address(zx), address(usdg), address(tsla), 100e6, d);
    }

    function test_0x_rejects_token_as_target() public {
        bytes memory d = abi.encodeWithSelector(
            bytes4(0x2213bc0b), address(usdg), address(usdg), 100e6, address(usdg), abi.encodeWithSelector(0xa9059cbb, attacker, 100e6)
        );
        vm.prank(agent);
        vm.expectRevert(ZeroExAdapter.BadTarget.selector);
        vault.swap(address(zx), address(usdg), address(tsla), 100e6, d);
    }

    function test_0x_checks_run_before_any_transfer() public {
        // a direct caller that approved nothing still gets the 0x error, not a transfer failure
        bytes memory d = _zxData(address(nvda), address(tsla), 100e6, address(zx));
        vm.expectRevert(ZeroExAdapter.TokenMismatch.selector);
        zx.swap(address(usdg), address(tsla), 100e6, 0, address(this), d);
    }

    // ─────────────────────────────── R6 LI.FI ───────────────────────────────

    function test_lifi_rejects_bridge_selector() public {
        assertFalse(lifi.selectorAllowed(LIFI_BRIDGE), "bridge selector allowed");
        assertTrue(lifi.selectorAllowed(LIFI_SINGLE), "single swap not allowed");
        assertTrue(lifi.selectorAllowed(LIFI_MULTI), "multi swap not allowed");
        assertFalse(lifi.selectorAllowed(bytes4(0)), "zero selector allowed");
        bytes memory d = abi.encodeCall(
            MockDiamond.startBridgeTokensViaAcrossV4, (bytes32(0), "", "", address(vault), 0, address(usdg), 100e6)
        );
        vm.prank(agent);
        vm.expectRevert(LifiAdapter.SelectorNotAllowed.selector);
        vault.swap(address(lifi), address(usdg), address(tsla), 100e6, d);
    }

    function test_lifi_rejects_foreign_receiver() public {
        vm.prank(agent);
        vm.expectRevert(LifiAdapter.ReceiverNotTo.selector);
        vault.swap(address(lifi), address(usdg), address(tsla), 100e6, _lifiData(address(usdg), address(tsla), 100e6, attacker));
    }

    function test_lifi_selector_set_is_fixed_at_deploy() public {
        bytes4[] memory none = new bytes4[](0);
        vm.expectRevert(LifiAdapter.BadSelectorSet.selector);
        new LifiAdapter(address(diamond), none);
        bytes4[] memory nine = new bytes4[](9);
        for (uint256 i; i < 9; i++) nine[i] = bytes4(uint32(i + 1));
        vm.expectRevert(LifiAdapter.BadSelectorSet.selector);
        new LifiAdapter(address(diamond), nine);
        bytes4[] memory eight = new bytes4[](8);
        for (uint256 i; i < 8; i++) eight[i] = bytes4(uint32(0xA0000000 + i));
        LifiAdapter l8 = new LifiAdapter(address(diamond), eight);
        for (uint256 i; i < 8; i++) assertTrue(l8.selectorAllowed(eight[i]), "packed selector lost");
        assertFalse(l8.selectorAllowed(bytes4(uint32(0xA0000008))), "unlisted selector allowed");
    }

    // ─────────────────────────────── R7 redirected output ───────────────────────────────

    function _redirected(address a, address venue, bytes memory d) internal {
        _setMode(venue, STEAL);
        uint256 before = usdg.balanceOf(address(vault));
        vm.prank(agent);
        vm.expectRevert(AgentVault.Slippage.selector);
        vault.swap(a, address(usdg), address(tsla), 1_000e6, d);
        assertEq(usdg.balanceOf(address(vault)), before, "vault lost input");
        assertEq(tsla.balanceOf(attacker), 0, "thief got paid");
    }

    function test_v4_redirected_output_reverts() public {
        _redirected(address(v4), address(pm), _v4Data(address(usdg), address(tsla)));
    }

    function test_v3_redirected_output_reverts() public {
        _redirected(address(v3), address(router), abi.encode(uint24(3000)));
    }

    function test_0x_redirected_output_reverts() public {
        _redirected(address(zx), address(settler), _zxData(address(usdg), address(tsla), 1_000e6, address(zx)));
    }

    function test_lifi_redirected_output_reverts() public {
        _redirected(address(lifi), address(diamond), _lifiData(address(usdg), address(tsla), 1_000e6, address(vault)));
    }

    // ─────────────────────────────── fuzz (D7 range) ───────────────────────────────

    function _fuzzSwap(address a, address venue, bytes memory d, uint256 amt, uint8 m) internal {
        _setMode(venue, m % 4);
        uint256 uBefore = usdg.balanceOf(address(vault));
        uint256 tBefore = tsla.balanceOf(address(vault));
        uint256 minOut = (amt * 25e26 / 1e18) * 9_900 / 10_000;
        vm.prank(agent);
        try vault.swap(a, address(usdg), address(tsla), amt, d) returns (uint256 got) {
            assertTrue(got >= minOut, "below minOut");
            assertEq(tsla.balanceOf(address(vault)) - tBefore, got, "got mismatch");
            assertTrue(uBefore - usdg.balanceOf(address(vault)) <= amt, "overspent");
        } catch {
            assertEq(usdg.balanceOf(address(vault)), uBefore, "partial state: USDG");
            assertEq(tsla.balanceOf(address(vault)), tBefore, "partial state: TSLA");
        }
        _holdsNothing(a);
    }

    function testFuzz_v4_amounts(uint256 amt, uint8 m) public {
        amt = bound(amt, 1e6, 2_500e6);
        _fuzzSwap(address(v4), address(pm), _v4Data(address(usdg), address(tsla)), amt, m);
    }

    function testFuzz_v3_amounts(uint256 amt, uint8 m) public {
        amt = bound(amt, 1e6, 2_500e6);
        _fuzzSwap(address(v3), address(router), abi.encode(uint24(500)), amt, m);
    }

    // ─────────────────────────────── R12 no admin surface ───────────────────────────────

    function _assertAbi(string memory name, string[] memory expected) internal view {
        string memory path = string.concat(avm.projectRoot(), "/out/", name, ".sol/", name, ".json");
        string[] memory got = avm.parseJsonKeys(avm.readFile(path), ".methodIdentifiers");
        assertEq(got.length, expected.length, string.concat(name, ": function count"));
        for (uint256 i; i < expected.length; i++) {
            bool found;
            for (uint256 j; j < got.length; j++) {
                if (keccak256(bytes(got[j])) == keccak256(bytes(expected[i]))) found = true;
            }
            assertTrue(found, string.concat(name, ": missing ", expected[i]));
        }
    }

    function test_no_admin_surface() public view {
        string memory sw = "swap(address,address,uint256,uint256,address,bytes)";
        string[] memory e = new string[](4);
        (e[0], e[1], e[2], e[3]) =
            (sw, "poolManager()", "unlockCallback(bytes)", "poolAllowed((address,address,uint24,int24,address))");
        _assertAbi("UniswapV4Adapter", e);
        e = new string[](2);
        (e[0], e[1]) = (sw, "router()");
        _assertAbi("UniswapV3Adapter", e);
        (e[0], e[1]) = (sw, "allowanceHolder()");
        _assertAbi("ZeroExAdapter", e);
        e = new string[](3);
        (e[0], e[1], e[2]) = (sw, "diamond()", "selectorAllowed(bytes4)");
        _assertAbi("LifiAdapter", e);
        e = new string[](7);
        e[6] = "rescue(address)"; // no admin: anyone calls it, the destination is fixed
        (e[0], e[1], e[2], e[3], e[4], e[5]) = (
            "deposit(address,uint256,bytes32)",
            "bridge()",
            "usdg()",
            "factory()",
            "encodeAccount(address,uint8)",
            "decodeAccount(bytes32)"
        );
        _assertAbi("ArcusGateway", e);
        e = new string[](5);
        e[4] = "rescue(address)";
        (e[0], e[1], e[2], e[3]) = ("deposit(address,uint256,bytes32)", "lighter()", "usdg()", "factory()");
        _assertAbi("LighterGateway", e);
    }
}
