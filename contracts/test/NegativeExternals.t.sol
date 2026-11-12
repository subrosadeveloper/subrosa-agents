// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AgentFixture} from "./utils/AgentFixture.sol";
import {AgentVaultFactory} from "../src/AgentVaultFactory.sol";
import {AgentVault} from "../src/AgentVault.sol";
import {AgentRegistry} from "../src/AgentRegistry.sol";
import {SubscriptionRouter} from "../src/SubscriptionRouter.sol";
import {Owned2Step} from "../src/utils/Owned2Step.sol";
import {ECDSA} from "../src/libraries/ECDSA.sol";
import {IERC20} from "../src/interfaces/IERC20.sol";

/// @notice Path 17: the negative paths of the signed (BySig) entry points, the ECDSA checks behind them, and
///         Owned2Step on both owned contracts.
contract NegativeExternalsTest is AgentFixture {
    uint256 internal constant N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141; // not-a-key: secp256k1 order
    address internal constant LIGHTER = address(0x7E9);

    function _venueDigest(address v, address ven, bytes32 acct, uint256 nonce, uint256 deadline)
        internal
        view
        returns (bytes32)
    {
        return factory.digest(keccak256(abi.encode(factory.VENUE_TYPEHASH(), v, ven, acct, nonce, deadline)));
    }

    function _revokeDigest(uint256 nonce, uint256 deadline) internal view returns (bytes32) {
        return factory.digest(keccak256(abi.encode(factory.REVOKE_TYPEHASH(), address(vault), nonce, deadline)));
    }

    // ───────────────────────────── setVenueAccountBySig ─────────────────────────────

    function test_setVenueAccountBySig_sets_and_cannot_replay() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 acct = bytes32(bytes20(owner));
        bytes memory sig = _sig(ownerPk, _venueDigest(address(vault), LIGHTER, acct, factory.nonces(owner), deadline));
        vm.prank(relayer);
        factory.setVenueAccountBySig(address(vault), LIGHTER, acct, deadline, sig);
        assertEq(vault.venueAccount(LIGHTER), acct, "account set by relay");
        assertEq(factory.nonces(owner), 1, "nonce used");
        vm.prank(relayer);
        vm.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.setVenueAccountBySig(address(vault), LIGHTER, acct, deadline, sig); // replay
    }

    function test_setVenueAccountBySig_rejects_redirected_account() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 acct = bytes32(bytes20(owner));
        bytes memory sig = _sig(ownerPk, _venueDigest(address(vault), LIGHTER, acct, 0, deadline));
        vm.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.setVenueAccountBySig(address(vault), LIGHTER, bytes32(bytes20(attacker)), deadline, sig);
        vm.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.setVenueAccountBySig(address(vault), address(0xBEEF), acct, deadline, sig); // other venue
        assertEq(vault.venueAccount(LIGHTER), bytes32(0), "nothing set");
    }

    function test_setVenueAccountBySig_rejects_expired_stranger_and_non_vault() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 acct = bytes32(bytes20(owner));
        bytes memory sig = _sig(ownerPk, _venueDigest(address(vault), LIGHTER, acct, 0, deadline));
        vm.warp(deadline + 1);
        vm.expectRevert(AgentVaultFactory.Expired.selector);
        factory.setVenueAccountBySig(address(vault), LIGHTER, acct, deadline, sig);

        deadline = block.timestamp + 1 hours;
        bytes memory strangerSig = _sig(0xBADBAD, _venueDigest(address(vault), LIGHTER, acct, 0, deadline));
        vm.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.setVenueAccountBySig(address(vault), LIGHTER, acct, deadline, strangerSig);

        vm.expectRevert(AgentVaultFactory.NotVault.selector);
        factory.setVenueAccountBySig(address(0xDEAD), LIGHTER, acct, deadline, strangerSig);
    }

    function test_setVenueAccount_direct_is_owner_only() public {
        vm.prank(attacker);
        vm.expectRevert();
        vault.setVenueAccount(LIGHTER, bytes32(bytes20(attacker)));
        vm.prank(agent);
        vm.expectRevert();
        vault.setVenueAccount(LIGHTER, bytes32(bytes20(agent)));
    }

    // ───────────────────────────── ECDSA through revokeBySig ─────────────────────────────

    function test_ecdsa_rejects_high_s_twin() public {
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ownerPk, _revokeDigest(0, deadline));
        // (r, N - s, v ^ 1) recovers the same signer: it must be refused, not accepted as a second encoding
        bytes memory twin = abi.encodePacked(r, bytes32(N - uint256(s)), v == 27 ? uint8(28) : uint8(27));
        vm.expectRevert(ECDSA.InvalidSignatureS.selector);
        factory.revokeBySig(address(vault), deadline, twin);
        assertTrue(vault.agentLive(), "still live");
        factory.revokeBySig(address(vault), deadline, abi.encodePacked(r, s, v)); // the canonical one works
        assertFalse(vault.agentLive(), "revoked");
    }

    function test_ecdsa_rejects_bad_v() public {
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ownerPk, _revokeDigest(0, deadline));
        uint8[4] memory bad = [v - 27, uint8(29), uint8(0), uint8(255)];
        for (uint256 i; i < bad.length; i++) {
            vm.expectRevert(ECDSA.InvalidSignatureV.selector);
            factory.revokeBySig(address(vault), deadline, abi.encodePacked(r, s, bad[i]));
        }
        assertTrue(vault.agentLive(), "still live");
    }

    function test_ecdsa_rejects_bad_length_and_zero_signer() public {
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ownerPk, _revokeDigest(0, deadline));
        vm.expectRevert(ECDSA.InvalidSignatureLength.selector);
        factory.revokeBySig(address(vault), deadline, abi.encodePacked(r, s)); // 64 bytes
        vm.expectRevert(ECDSA.InvalidSignatureLength.selector);
        factory.revokeBySig(address(vault), deadline, abi.encodePacked(r, s, v, uint8(0))); // 66 bytes
        vm.expectRevert(ECDSA.InvalidSigner.selector);
        factory.revokeBySig(address(vault), deadline, abi.encodePacked(bytes32(0), s, v)); // r = 0 recovers nobody
    }

    function test_revoke_and_withdraw_bySig_expired_and_wrong_signer() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sig(0xBADBAD, _revokeDigest(0, deadline));
        vm.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.revokeBySig(address(vault), deadline, sig);
        sig = _sig(ownerPk, _revokeDigest(0, deadline));
        vm.warp(deadline + 1);
        vm.expectRevert(AgentVaultFactory.Expired.selector);
        factory.revokeBySig(address(vault), deadline, sig);

        deadline = block.timestamp + 1 hours;
        bytes32 sh = keccak256(
            abi.encode(factory.WITHDRAW_TYPEHASH(), address(vault), address(usdg), owner, 1e6, uint256(0), deadline)
        );
        sig = _sig(ownerPk, factory.digest(sh));
        vm.warp(deadline + 1);
        vm.expectRevert(AgentVaultFactory.Expired.selector);
        factory.withdrawBySig(address(vault), address(usdg), owner, 1e6, deadline, sig);
        vm.expectRevert(AgentVaultFactory.NotVault.selector);
        factory.withdrawBySig(address(0xDEAD), address(usdg), owner, 1e6, deadline, sig);
    }

    // ───────────────────────────── Owned2Step (registry and router) ─────────────────────────────

    function _twoStep(Owned2Step o) internal {
        address next = address(0x0E1);
        vm.prank(attacker);
        vm.expectRevert(Owned2Step.NotOwner.selector);
        o.transferOwnership(attacker);
        vm.prank(attacker);
        vm.expectRevert(Owned2Step.NotPendingOwner.selector);
        o.acceptOwnership(); // nothing pending
        vm.prank(safe);
        o.transferOwnership(next);
        assertEq(o.owner(), safe, "owner unchanged until accepted");
        assertEq(o.pendingOwner(), next, "pending");
        vm.prank(attacker);
        vm.expectRevert(Owned2Step.NotPendingOwner.selector);
        o.acceptOwnership();
        vm.prank(safe);
        vm.expectRevert(Owned2Step.NotPendingOwner.selector);
        o.acceptOwnership(); // the old owner cannot accept for the new one
        vm.prank(next);
        o.acceptOwnership();
        assertEq(o.owner(), next, "moved");
        assertEq(o.pendingOwner(), address(0), "pending cleared");
        vm.prank(safe);
        vm.expectRevert(Owned2Step.NotOwner.selector);
        o.transferOwnership(safe); // the old owner lost power
        vm.prank(next);
        vm.expectRevert(Owned2Step.NotPendingOwner.selector);
        o.acceptOwnership(); // no double accept
    }

    function test_owned2step_registry() public {
        _twoStep(Owned2Step(address(registry)));
        vm.prank(safe);
        vm.expectRevert(Owned2Step.NotOwner.selector);
        registry.queueAdapter(address(0xADA));
    }

    function test_owned2step_router() public {
        SubscriptionRouter r =
            new SubscriptionRouter(safe, IERC20(address(usdg)), address(1), address(2), address(3), address(4));
        _twoStep(Owned2Step(address(r)));
        vm.prank(safe);
        vm.expectRevert(Owned2Step.NotOwner.selector);
        r.queuePayees(address(1), address(1), address(1), address(1));
    }

    function test_owned2step_transfer_can_be_cancelled_and_zero_owner_refused() public {
        vm.startPrank(safe);
        registry.transferOwnership(attacker);
        registry.transferOwnership(address(0)); // cancels the pending transfer
        vm.stopPrank();
        vm.prank(attacker);
        vm.expectRevert(Owned2Step.NotPendingOwner.selector);
        registry.acceptOwnership();
        vm.expectRevert(Owned2Step.ZeroAddress.selector);
        new AgentRegistry(address(0), 2 days);
        vm.expectRevert(Owned2Step.ZeroAddress.selector);
        new SubscriptionRouter(address(0), IERC20(address(usdg)), address(1), address(2), address(3), address(4));
    }

    // ───────────────────────────── registry: owner-only and timing on every setter ─────────────────────────────

    function test_registry_owner_only_setters() public {
        vm.startPrank(attacker);
        vm.expectRevert(Owned2Step.NotOwner.selector);
        registry.queueVenue(attacker);
        vm.expectRevert(Owned2Step.NotOwner.selector);
        registry.queueDelay(2 days);
        vm.expectRevert(Owned2Step.NotOwner.selector);
        registry.delistAsset(address(nvda));
        vm.expectRevert(Owned2Step.NotOwner.selector);
        registry.removeAdapter(address(adapter));
        vm.expectRevert(Owned2Step.NotOwner.selector);
        registry.removeVenue(address(venue));
        vm.stopPrank();
    }

    function test_registry_apply_too_early() public {
        vm.startPrank(safe);
        registry.queueAdapter(address(0xADA));
        registry.queueVenue(address(0x7E9));
        registry.queueDelay(3 days);
        vm.stopPrank();
        vm.expectRevert(AgentRegistry.TooEarly.selector);
        registry.applyAdapter(address(0xADA));
        vm.expectRevert(AgentRegistry.TooEarly.selector);
        registry.applyVenue(address(0x7E9));
        vm.expectRevert(AgentRegistry.TooEarly.selector);
        registry.applyDelay();
        vm.prank(safe);
        vm.expectRevert(AgentRegistry.BadDelay.selector);
        registry.queueDelay(31 days);
    }

    // The owner exit stays open through every one of these refusals.
    function test_owner_exit_open_after_refusals() public {
        test_ecdsa_rejects_bad_v();
        uint256 before = usdg.balanceOf(owner);
        vm.prank(owner);
        vault.withdraw(address(usdg), owner, 1e6);
        assertEq(usdg.balanceOf(owner), before + 1e6, "withdraw works");
    }
}
