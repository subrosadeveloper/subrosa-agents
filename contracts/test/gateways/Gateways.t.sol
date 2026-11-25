// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AgentFixture} from "../utils/AgentFixture.sol";
import {ArcusGateway} from "../../src/gateways/ArcusGateway.sol";
import {LighterGateway} from "../../src/gateways/LighterGateway.sol";
import {IArcusBridgeVault, ILighter, IVaultFactory} from "../../src/adapters/interfaces/IVenues.sol";
import {MockArcusBridge, MockLighter} from "../adapters/utils/AdapterMocks.sol";

/// @notice Rules R10 and R11 of todo 05, through the real AgentVault.fundVenue, on local venue doubles.
contract GatewaysTest is AgentFixture {
    MockArcusBridge internal bridge;
    MockLighter internal lighterMock;
    ArcusGateway internal arcus;
    LighterGateway internal lighter;

    function setUp() public override {
        super.setUp();
        bridge = new MockArcusBridge();
        bridge.setConfig(address(tsla), true, 5e15);
        bridge.setConfig(address(usdg), false, 0); // the live config: no on-chain USDG deposit
        lighterMock = new MockLighter(address(usdg));
        arcus = new ArcusGateway(IArcusBridgeVault(address(bridge)), address(usdg), IVaultFactory(address(factory)));
        lighter = new LighterGateway(ILighter(address(lighterMock)), address(usdg), IVaultFactory(address(factory)));
        vm.startPrank(safe);
        registry.queueVenue(address(arcus));
        registry.queueVenue(address(lighter));
        vm.stopPrank();
        vm.warp(block.timestamp + 1 days);
        registry.applyVenue(address(arcus));
        registry.applyVenue(address(lighter));
        nvdaFeed.pushNow(200e8);
        tslaFeed.pushNow(400e8);
        tsla.mint(address(vault), 10e18);
        vm.startPrank(owner);
        vault.setVenueAccount(address(arcus), arcus.encodeAccount(owner, 2));
        vault.setVenueAccount(address(lighter), bytes32(bytes20(owner)));
        vm.stopPrank();
    }

    function _fund(address venue, address token, uint256 amt) internal {
        vm.prank(agent);
        vault.fundVenue(venue, token, amt);
    }

    // ─────────────────────────────── R10 Arcus ───────────────────────────────

    function test_arcus_deposit_lands_for_owner_and_index() public {
        _fund(address(arcus), address(tsla), 1e18);
        assertEq(bridge.pending(owner, 2, address(tsla)), 1e18, "not pending for (owner, 2)");
        assertEq(tsla.balanceOf(address(arcus)), 0, "gateway holds tokens");
        assertEq(tsla.allowance(address(arcus), address(bridge)), 0, "gateway allowance");
    }

    function test_arcus_refuses_usdg() public {
        vm.prank(agent);
        vm.expectRevert(ArcusGateway.UsdgNotOnChain.selector);
        vault.fundVenue(address(arcus), address(usdg), 100e6);
    }

    function test_arcus_refuses_disallowed_token_and_small_amount() public {
        vm.prank(agent);
        vm.expectRevert(ArcusGateway.TokenNotAllowed.selector);
        vault.fundVenue(address(arcus), address(nvda), 1e18);
        vm.prank(agent);
        vm.expectRevert(ArcusGateway.BelowMinimum.selector);
        vault.fundVenue(address(arcus), address(tsla), 5e15 - 1);
        _fund(address(arcus), address(tsla), 5e15); // the minimum itself is fine
    }

    function test_arcus_index_range() public view {
        for (uint8 i; i <= 9; i++) {
            (address o, uint8 idx) = arcus.decodeAccount(arcus.encodeAccount(owner, i));
            assertEq(o, owner, "owner round trip");
            assertEq(uint256(idx), uint256(i), "index round trip");
        }
        bytes32 ten = bytes32(bytes20(owner)) | bytes32(uint256(10) << 88);
        bytes32 dirty = arcus.encodeAccount(owner, 1) | bytes32(uint256(1));
        bytes32 dirtyHigh = arcus.encodeAccount(owner, 1) | bytes32(uint256(1) << 87);
        _expectBadAccount(ten);
        _expectBadAccount(dirty);
        _expectBadAccount(dirtyHigh);
        _expectBadAccount(bytes32(0));
    }

    function _expectBadAccount(bytes32 a) internal view {
        try arcus.decodeAccount(a) returns (address, uint8) {
            fail("bad account decoded");
        } catch (bytes memory e) {
            assertEq(bytes4(e), ArcusGateway.BadAccount.selector, "wrong error");
        }
    }

    function test_arcus_encode_refuses_index_over_9() public {
        vm.expectRevert(ArcusGateway.BadAccount.selector);
        arcus.encodeAccount(owner, 10);
    }

    function test_arcus_owner_must_match_vault_owner() public {
        bytes32 other = arcus.encodeAccount(attacker, 0);
        vm.prank(owner);
        vault.setVenueAccount(address(arcus), other);
        vm.prank(agent);
        vm.expectRevert(ArcusGateway.OwnerMismatch.selector);
        vault.fundVenue(address(arcus), address(tsla), 1e18);
        // and a direct caller that is not a vault cannot use the gateway either
        bytes32 mine = arcus.encodeAccount(owner, 0);
        vm.expectRevert();
        arcus.deposit(address(tsla), 1e18, mine);
    }

    // ─────────────────────────────── R11 Lighter ───────────────────────────────

    function test_lighter_deposit_credits_owner() public {
        _fund(address(lighter), address(usdg), 25e6);
        assertEq(lighterMock.credited(owner), 25e6, "owner not credited");
        assertEq(usdg.balanceOf(address(lighter)), 0, "gateway holds USDG");
        assertEq(usdg.allowance(address(lighter), address(lighterMock)), 0, "gateway allowance");
    }

    function test_lighter_usdg_only() public {
        vm.prank(agent);
        vm.expectRevert(LighterGateway.UsdgOnly.selector);
        vault.fundVenue(address(lighter), address(tsla), 1e18);
    }

    function test_lighter_min_amount() public {
        vm.prank(agent);
        vm.expectRevert(LighterGateway.BelowMinimum.selector);
        vault.fundVenue(address(lighter), address(usdg), 1e6 - 1);
        _fund(address(lighter), address(usdg), 1e6);
        assertEq(lighterMock.credited(owner), 1e6, "1 USDG not credited");
    }

    function test_lighter_owner_must_match() public {
        vm.prank(owner);
        vault.setVenueAccount(address(lighter), bytes32(bytes20(attacker)));
        vm.prank(agent);
        vm.expectRevert(LighterGateway.OwnerMismatch.selector);
        vault.fundVenue(address(lighter), address(usdg), 10e6);
        vm.prank(owner);
        vault.setVenueAccount(address(lighter), bytes32(bytes20(owner)) | bytes32(uint256(7)));
        vm.prank(agent);
        vm.expectRevert(LighterGateway.BadAccount.selector);
        vault.fundVenue(address(lighter), address(usdg), 10e6);
    }

    // ─────────────── RC1 (r1-vault-01, r1-adapters-01): a donation never blocks funding ───────────────

    function test_donation_of_one_wei_does_not_brick_lighter_funding() public {
        usdg.mint(attacker, 1);
        vm.prank(attacker);
        usdg.transfer(address(lighter), 1);
        _fund(address(lighter), address(usdg), 2e6);
        assertEq(lighterMock.credited(owner), 2e6, "owner not credited after donation");
        assertEq(usdg.balanceOf(address(lighter)), 1, "the donated wei is not the vault's");
        _fund(address(lighter), address(usdg), 2e6); // and again: the dust never sticks
        assertEq(lighterMock.credited(owner), 4e6, "second funding failed");
    }

    function test_donation_of_one_wei_does_not_brick_arcus_funding() public {
        tsla.mint(attacker, 1);
        vm.prank(attacker);
        tsla.transfer(address(arcus), 1);
        _fund(address(arcus), address(tsla), 1e18);
        assertEq(bridge.pending(owner, 2, address(tsla)), 1e18, "not pending after donation");
        assertEq(tsla.balanceOf(address(arcus)), 1, "the donated wei is not the vault's");
        _fund(address(arcus), address(tsla), 1e18);
        assertEq(bridge.pending(owner, 2, address(tsla)), 2e18, "second funding failed");
    }

    /// Donated tokens never block funding and are not stuck: anyone can send them to the registry owner.
    function test_gateway_donations_go_to_the_registry_owner() public {
        usdg.mint(address(lighter), 7e6);
        tsla.mint(address(arcus), 3e18);
        _fund(address(lighter), address(usdg), 10e6); // a deposit is exact with a donation sitting there
        assertEq(usdg.balanceOf(address(lighter)), 7e6, "deposit leaves the donation alone");
        uint256 vaultUsdg = usdg.balanceOf(address(vault));

        vm.prank(attacker); // anyone may call; the destination is not theirs to pick
        assertEq(lighter.rescue(address(usdg)), 7e6, "amount");
        vm.prank(attacker);
        arcus.rescue(address(tsla));
        assertEq(usdg.balanceOf(safe), 7e6, "USDG to the registry owner");
        assertEq(tsla.balanceOf(safe), 3e18, "stock to the registry owner");
        assertEq(usdg.balanceOf(attacker) + tsla.balanceOf(attacker), 0, "caller gets nothing");
        assertEq(usdg.balanceOf(address(lighter)) + tsla.balanceOf(address(arcus)), 0, "gateways empty");
        assertEq(usdg.balanceOf(address(vault)), vaultUsdg, "vault untouched");
        assertEq(lighter.rescue(address(usdg)), 0, "nothing left to move");
        _fund(address(lighter), address(usdg), 10e6); // funding still works
    }

    /// A contract that merely exposes owner() is not a vault: only vaults the factory opened may deposit.
    function test_gateways_accept_only_factory_vaults() public {
        FakeVault fake = new FakeVault(owner);
        usdg.mint(address(fake), 10e6);
        tsla.mint(address(fake), 1e18);
        vm.startPrank(address(fake));
        usdg.approve(address(lighter), 10e6);
        tsla.approve(address(arcus), 1e18);
        vm.expectRevert(LighterGateway.NotVault.selector);
        lighter.deposit(address(usdg), 10e6, bytes32(bytes20(owner)));
        bytes32 acct = arcus.encodeAccount(owner, 2);
        vm.expectRevert(ArcusGateway.NotVault.selector);
        arcus.deposit(address(tsla), 1e18, acct);
        vm.stopPrank();
        assertEq(address(lighter.factory()), address(factory), "lighter bound to the factory");
        assertEq(address(arcus.factory()), address(factory), "arcus bound to the factory");
        // the real vault still funds its owner's account
        _fund(address(lighter), address(usdg), 10e6);
        _fund(address(arcus), address(tsla), 1e18);
    }
}

contract FakeVault {
    address public owner;

    constructor(address o) {
        owner = o;
    }
}
