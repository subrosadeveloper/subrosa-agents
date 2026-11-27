// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AgentFixture} from "./utils/AgentFixture.sol";
import {vmx} from "./utils/VmExt.sol";
import {AgentVault} from "../src/AgentVault.sol";
import {AgentVaultFactory} from "../src/AgentVaultFactory.sol";
import {Policy} from "../src/libraries/AgentTypes.sol";

/// @notice D47: the store-only HyperCore binding on the vault and its signed form on the factory.
contract HyperCoreBindTest is AgentFixture {
    address internal constant HL = address(0x41C0);
    address internal constant KEEPER = address(0x4EE9);

    event HyperCoreAccountBound(address indexed hlAccount, address indexed registrar);

    function _bindSig(uint256 pk, address v, address hl, address reg, uint256 nonce, uint256 deadline)
        internal
        view
        returns (bytes memory)
    {
        bytes32 sh = keccak256(abi.encode(factory.BIND_TYPEHASH(), v, hl, reg, nonce, deadline));
        return _sig(pk, factory.digest(sh));
    }

    function _bound() internal view returns (address a, address r) {
        (a, r) = vault.hyperCoreBinding();
    }

    function test_owner_binds_changes_and_clears() public {
        vmx.expectEmit(true, true, false, true);
        emit HyperCoreAccountBound(HL, KEEPER);
        vm.prank(owner);
        vault.bindHyperCoreAccount(HL, KEEPER);
        (address a, address r) = _bound();
        assertEq(a, HL, "account");
        assertEq(r, KEEPER, "registrar");
        assertEq(vault.hlAccount(), HL, "public getter");

        vm.prank(owner);
        vault.bindHyperCoreAccount(address(0x41C1), address(0x4EEA)); // can be changed
        (a, r) = _bound();
        assertEq(a, address(0x41C1), "changed account");
        assertEq(r, address(0x4EEA), "changed registrar");

        vm.prank(owner);
        vault.bindHyperCoreAccount(address(0), address(0)); // and cleared
        (a, r) = _bound();
        assertEq(a, address(0), "cleared account");
        assertEq(r, address(0), "cleared registrar");
    }

    function test_half_binding_is_refused() public {
        vm.startPrank(owner);
        vm.expectRevert(AgentVault.BadBinding.selector);
        vault.bindHyperCoreAccount(HL, address(0));
        vm.expectRevert(AgentVault.BadBinding.selector);
        vault.bindHyperCoreAccount(address(0), KEEPER);
        vm.stopPrank();
    }

    function test_only_owner_or_factory_binds() public {
        address[3] memory who = [agent, attacker, safe];
        for (uint256 i; i < 3; i++) {
            vm.prank(who[i]);
            vm.expectRevert(AgentVault.NotOwner.selector);
            vault.bindHyperCoreAccount(HL, who[i]);
        }
        (address a,) = _bound();
        assertEq(a, address(0), "nothing bound");
    }

    function test_bind_never_touches_funds_or_policy() public {
        uint256 bal = usdc.balanceOf(address(vault));
        (address ag, uint64 until,,,) = vault.policy();
        vm.prank(owner);
        vault.bindHyperCoreAccount(HL, KEEPER);
        assertEq(usdc.balanceOf(address(vault)), bal, "balance unchanged");
        assertEq(usdc.balanceOf(HL), 0, "nothing sent to the account");
        assertEq(usdc.balanceOf(KEEPER), 0, "nothing sent to the registrar");
        (address ag2, uint64 until2,,,) = vault.policy();
        assertEq(ag2, ag, "agent unchanged");
        assertEq(uint256(until2), uint256(until), "expiry unchanged");
        vm.prank(owner);
        vault.withdraw(address(usdc), owner, type(uint256).max); // exit still works with a binding
        assertEq(usdc.balanceOf(owner), bal, "owner got everything");
    }

    function test_revoke_clears_the_binding() public {
        vm.prank(owner);
        vault.bindHyperCoreAccount(HL, KEEPER);
        vmx.expectEmit(true, true, false, true);
        emit HyperCoreAccountBound(address(0), address(0));
        vm.prank(owner);
        vault.revoke();
        (address a, address r) = _bound();
        assertEq(a, address(0), "account cleared by revoke");
        assertEq(r, address(0), "registrar cleared by revoke");
    }

    function test_bind_by_sig_relayed() public {
        uint256 deadline = block.timestamp + 1 hours;
        uint256 n = factory.nonces(owner);
        bytes memory sig = _bindSig(ownerPk, address(vault), HL, KEEPER, n, deadline);
        vm.prank(relayer);
        factory.bindHyperCoreAccountBySig(address(vault), HL, KEEPER, deadline, sig);
        (address a, address r) = _bound();
        assertEq(a, HL, "bound by sig");
        assertEq(r, KEEPER, "registrar by sig");
        assertEq(factory.nonces(owner), n + 1, "nonce used");
        // replay
        vm.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.bindHyperCoreAccountBySig(address(vault), HL, KEEPER, deadline, sig);
    }

    function test_bind_by_sig_tampered_registrar_or_account() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _bindSig(ownerPk, address(vault), HL, KEEPER, factory.nonces(owner), deadline);
        vm.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.bindHyperCoreAccountBySig(address(vault), HL, attacker, deadline, sig);
        vm.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.bindHyperCoreAccountBySig(address(vault), attacker, KEEPER, deadline, sig);
        // a signature by anyone but the owner
        bytes memory other = _bindSig(0xBAD5, address(vault), HL, attacker, factory.nonces(owner), deadline);
        vm.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.bindHyperCoreAccountBySig(address(vault), HL, attacker, deadline, other);
        (address a,) = _bound();
        assertEq(a, address(0), "nothing bound");
    }

    function test_bind_by_sig_expired_and_unknown_vault() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _bindSig(ownerPk, address(vault), HL, KEEPER, factory.nonces(owner), deadline);
        vm.warp(deadline + 1);
        vm.expectRevert(AgentVaultFactory.Expired.selector);
        factory.bindHyperCoreAccountBySig(address(vault), HL, KEEPER, deadline, sig);
        vm.expectRevert(AgentVaultFactory.NotVault.selector);
        factory.bindHyperCoreAccountBySig(address(0xDEAD), HL, KEEPER, deadline, sig);
    }

    function test_bind_typehash_is_the_published_string() public view {
        assertEq(
            uint256(factory.BIND_TYPEHASH()),
            uint256(keccak256("BindHyperCore(address vault,address hlAccount,address registrar,uint256 nonce,uint256 deadline)")),
            "typehash"
        );
    }
}

/// @notice EIP-712 on Elysium: the domain follows the chain id, and a signature made for one chain is refused on
///         another (mainnet 99901, testnet 99801).
contract ElysiumDomainTest is AgentFixture {
    function _domain(uint256 id) internal view returns (bytes32) {
        return keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Agent Vaults"),
                keccak256("1"),
                id,
                address(factory)
            )
        );
    }

    function _openSig(bytes32 salt, Policy memory p, uint256 deadline) internal view returns (bytes memory) {
        bytes32 sh = keccak256(
            abi.encode(factory.OPEN_TYPEHASH(), owner, salt, factory.policyHash(p), factory.nonces(owner), deadline)
        );
        return _sig(ownerPk, factory.digest(sh));
    }

    function _check(uint256 id, uint256 other) internal {
        vmx.chainId(id);
        assertEq(uint256(factory.DOMAIN_SEPARATOR()), uint256(_domain(id)), "domain names the chain");
        (,,, uint256 cid,,,) = factory.eip712Domain();
        assertEq(cid, id, "ERC-5267 chain id");
        bytes32 salt = keccak256(abi.encode("elysium", id));
        Policy memory p = _policy();
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _openSig(salt, p, deadline);
        // the same signature on the other Elysium chain is refused
        vmx.chainId(other);
        vm.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.openBySig(owner, salt, p, deadline, sig);
        vmx.chainId(id);
        vm.prank(relayer);
        address v = factory.openBySig(owner, salt, p, deadline, sig);
        assertEq(v, factory.vaultOf(owner, salt), "opened at the predicted address");
        assertEq(AgentVault(v).owner(), owner, "owner");
    }

    function test_eip712_on_elysium_mainnet() public {
        _check(99901, 99801);
    }

    function test_eip712_on_elysium_testnet() public {
        _check(99801, 99901);
    }
}
