// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AgentFixture} from "./utils/AgentFixture.sol";
import {AgentVaultFactory} from "../src/AgentVaultFactory.sol";
import {Policy} from "../src/libraries/AgentTypes.sol";

/// @notice Review r1 P-B-01: what a direct owner call does to owner signatures already handed out.
///         Rule (SECURITY.md "Signed actions"): every *BySig action and invalidateNonce() use up the owner's one
///         factory nonce; a direct owner call (revoke, setPolicy, bindHyperCoreAccount, withdraw) does not. So a
///         direct revoke kills the agent and clears the binding now, but a bind or setPolicy signature given out
///         earlier stays valid until its deadline. To kill held signatures the owner revokes by signature
///         (revokeBySig) or calls factory.invalidateNonce() once. A direct revoke deliberately leaves a held
///         withdrawBySig valid, so a relayed exit already on its way is never cancelled by it.
contract HeldSignaturesTest is AgentFixture {
    address internal constant HL = address(0x41C0);
    address internal constant KEEPER = address(0x4EE9);

    function _bindSig(uint256 nonce, uint256 deadline) internal view returns (bytes memory) {
        bytes32 sh = keccak256(abi.encode(factory.BIND_TYPEHASH(), address(vault), HL, KEEPER, nonce, deadline));
        return _sig(ownerPk, factory.digest(sh));
    }

    function _policySig(Policy memory p, uint256 nonce, uint256 deadline) internal view returns (bytes memory) {
        bytes32 sh =
            keccak256(abi.encode(factory.SET_POLICY_TYPEHASH(), address(vault), factory.policyHash(p), nonce, deadline));
        return _sig(ownerPk, factory.digest(sh));
    }

    function _revokeSig(uint256 nonce, uint256 deadline) internal view returns (bytes memory) {
        bytes32 sh = keccak256(abi.encode(factory.REVOKE_TYPEHASH(), address(vault), nonce, deadline));
        return _sig(ownerPk, factory.digest(sh));
    }

    function _withdrawSig(uint256 nonce, uint256 deadline) internal view returns (bytes memory) {
        bytes32 sh = keccak256(
            abi.encode(factory.WITHDRAW_TYPEHASH(), address(vault), address(usdc), owner, type(uint256).max, nonce, deadline)
        );
        return _sig(ownerPk, factory.digest(sh));
    }

    function _bound() internal view returns (address a) {
        (a,) = vault.hyperCoreBinding();
    }

    // ── path 1: direct revoke, then invalidateNonce: every held signature is dead ──

    function test_direct_revoke_then_invalidateNonce_kills_a_held_bind() public {
        uint256 deadline = block.timestamp + 1 days;
        bytes memory held = _bindSig(factory.nonces(owner), deadline);
        vm.prank(owner);
        vault.revoke();
        vm.prank(owner);
        factory.invalidateNonce();
        vm.prank(relayer);
        vm.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.bindHyperCoreAccountBySig(address(vault), HL, KEEPER, deadline, held);
        assertEq(_bound(), address(0), "binding stays cleared");
    }

    function test_direct_revoke_then_invalidateNonce_kills_a_held_setPolicy() public {
        uint256 deadline = block.timestamp + 1 days;
        bytes memory held = _policySig(_policy(), factory.nonces(owner), deadline);
        vm.prank(owner);
        vault.revoke();
        vm.prank(owner);
        factory.invalidateNonce();
        vm.prank(relayer);
        vm.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.setPolicyBySig(address(vault), _policy(), deadline, held);
        assertTrue(!vault.agentLive(), "agent stays revoked");
    }

    // ── path 2: revokeBySig uses the nonce itself: held bind and setPolicy are dead with no extra step ──

    function test_revokeBySig_kills_held_bind_and_setPolicy() public {
        uint256 deadline = block.timestamp + 1 days;
        uint256 n = factory.nonces(owner);
        bytes memory bind = _bindSig(n, deadline);
        bytes memory pol = _policySig(_policy(), n, deadline);
        vm.prank(owner);
        vault.bindHyperCoreAccount(HL, KEEPER);
        factory.revokeBySig(address(vault), deadline, _revokeSig(n, deadline));
        assertEq(_bound(), address(0), "revokeBySig clears the binding");
        vm.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.bindHyperCoreAccountBySig(address(vault), HL, KEEPER, deadline, bind);
        vm.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.setPolicyBySig(address(vault), _policy(), deadline, pol);
        assertTrue(!vault.agentLive(), "agent stays revoked");
    }

    // ── the documented gap, pinned: without either step a held signature still lands (until its deadline) ──

    function test_held_bind_and_setPolicy_outlive_a_direct_revoke_until_the_deadline() public {
        uint256 deadline = block.timestamp + 1 days;
        uint256 n = factory.nonces(owner);
        bytes memory bind = _bindSig(n, deadline);
        vm.prank(owner);
        vault.revoke();
        factory.bindHyperCoreAccountBySig(address(vault), HL, KEEPER, deadline, bind);
        assertEq(_bound(), HL, "a held bind lands after a direct revoke (owners use invalidateNonce)");
        bytes memory pol = _policySig(_policy(), n + 1, deadline);
        vm.prank(owner);
        vault.revoke();
        vm.warp(deadline + 1);
        vm.expectRevert(AgentVaultFactory.Expired.selector);
        factory.setPolicyBySig(address(vault), _policy(), deadline, pol);
    }

    // ── why the contract does not burn the nonce on a direct revoke: a relayed exit is never cancelled by it ──

    function test_direct_revoke_leaves_a_held_withdraw_valid() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory w = _withdrawSig(factory.nonces(owner), deadline);
        uint256 bal = usdc.balanceOf(address(vault));
        vm.prank(owner);
        vault.revoke();
        vm.prank(relayer);
        factory.withdrawBySig(address(vault), address(usdc), owner, type(uint256).max, deadline, w);
        assertEq(usdc.balanceOf(owner), bal, "the relayed exit still lands");
    }

    /// A held bind loses to a withdrawBySig that used the same nonce first, then fails cleanly.
    function test_nonce_ordering_withdraw_first_then_bind_fails() public {
        uint256 deadline = block.timestamp + 1 hours;
        uint256 n = factory.nonces(owner);
        bytes memory bind = _bindSig(n, deadline);
        factory.withdrawBySig(address(vault), address(usdc), owner, type(uint256).max, deadline, _withdrawSig(n, deadline));
        vm.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.bindHyperCoreAccountBySig(address(vault), HL, KEEPER, deadline, bind);
        assertEq(_bound(), address(0), "unbound");
    }
}
