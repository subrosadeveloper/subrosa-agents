// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AgentFixture} from "./utils/AgentFixture.sol";
import {AgentVault} from "../src/AgentVault.sol";
import {AgentVaultFactory} from "../src/AgentVaultFactory.sol";
import {Policy} from "../src/libraries/AgentTypes.sol";

contract FactoryTest is AgentFixture {
    function _setPolicySig(Policy memory p, uint256 deadline, uint256 pk) internal view returns (bytes memory) {
        bytes32 ph = keccak256(
            abi.encode(factory.POLICY_TYPEHASH(), p.agent, p.agentUntil, p.dayCapUsd6, p.maxTradeUsd6, p.maxSlippageBps)
        );
        bytes32 sh = keccak256(
            abi.encode(factory.SET_POLICY_TYPEHASH(), address(vault), ph, factory.nonces(owner), deadline)
        );
        return _sig(pk, factory.digest(sh));
    }

    function test_setPolicyBySig_rotates_agent_and_expiry() public {
        address newAgent = address(0xA6E8);
        Policy memory p = Policy(newAgent, uint64(block.timestamp + 90 days), 8_000e6, 2_000e6, 50);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _setPolicySig(p, deadline, ownerPk);

        // a relayer cannot change a single field of what the owner signed
        Policy memory tampered = Policy(attacker, p.agentUntil, p.dayCapUsd6, p.maxTradeUsd6, p.maxSlippageBps);
        vm.prank(relayer);
        vm.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.setPolicyBySig(address(vault), tampered, deadline, sig);

        vm.prank(relayer); // the owner pays no gas
        factory.setPolicyBySig(address(vault), p, deadline, sig);
        (address a, uint64 until, uint64 day, uint64 trade, uint16 slip) = vault.policy();
        assertEq(a, newAgent, "agent rotated");
        assertEq(uint256(until), block.timestamp + 90 days, "expiry moved");
        assertEq(uint256(day), 8_000e6, "day cap");
        assertEq(uint256(trade), 2_000e6, "trade cap");
        assertEq(uint256(slip), 50, "slippage");

        // the old key is dead, the new one trades
        vm.prank(agent);
        vm.expectRevert(AgentVault.NotAgent.selector);
        vault.swap(address(adapter), address(usdg), address(nvda), 1_000e6, "");
        vm.prank(newAgent);
        vault.swap(address(adapter), address(usdg), address(nvda), 1_000e6, "");

        // no replay, and nobody but the owner can sign one
        vm.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.setPolicyBySig(address(vault), p, deadline, sig);
        bytes memory forged = _setPolicySig(p, deadline, 0xBADBAD);
        vm.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.setPolicyBySig(address(vault), p, deadline, forged);
        vm.expectRevert(AgentVaultFactory.NotVault.selector);
        factory.setPolicyBySig(address(0xDEAD), p, deadline, sig);
    }

    function test_invalidateNonce_kills_a_signed_action() public {
        // the owner signed a policy change, then thinks better of it before any relayer submits it
        Policy memory p = Policy(address(0xA6E8), uint64(block.timestamp + 90 days), 8_000e6, 2_000e6, 50);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _setPolicySig(p, deadline, ownerPk);
        uint256 n = factory.nonces(owner);
        vm.prank(attacker);
        factory.invalidateNonce(); // someone else's call moves only their own nonce
        assertEq(factory.nonces(owner), n, "owner nonce untouched by a stranger");
        vm.prank(owner);
        factory.invalidateNonce();
        assertEq(factory.nonces(owner), n + 1, "nonce burned");
        vm.prank(relayer);
        vm.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.setPolicyBySig(address(vault), p, deadline, sig);
        (address a,,,,) = vault.policy();
        assertEq(a, agent, "policy unchanged");

        // the owner's exit by signature still works with the next nonce
        bytes32 sh = keccak256(
            abi.encode(
                factory.WITHDRAW_TYPEHASH(),
                address(vault),
                address(usdg),
                owner,
                type(uint256).max,
                factory.nonces(owner),
                deadline
            )
        );
        vm.prank(relayer);
        factory.withdrawBySig(
            address(vault), address(usdg), owner, type(uint256).max, deadline, _sig(ownerPk, factory.digest(sh))
        );
        assertEq(usdg.balanceOf(address(vault)), 0, "owner withdraws everything");
    }
}
