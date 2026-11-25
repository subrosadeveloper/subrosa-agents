// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ForkBase} from "../adapters/ForkBase.sol";
import {avm, AdapterVm, IERC20Min, ForkDeal} from "../adapters/utils/AdapterVm.sol";
import {ArcusGateway} from "../../src/gateways/ArcusGateway.sol";
import {LighterGateway} from "../../src/gateways/LighterGateway.sol";
import {IArcusBridgeVault, ILighter, IVaultFactory} from "../../src/adapters/interfaces/IVenues.sol";

/// @notice R10 / R11 fork tests against the live Arcus BridgeVault and Lighter contracts on 4663, funded through the
///         real AgentVault.fundVenue. Also pins the verify-item-4 finding: an expired Arcus deposit made through the
///         gateway is reclaimable only by the owner, and the refund goes to the owner, never to the gateway.
contract GatewaysForkTest is ForkBase {
    bytes32 internal constant DEPOSIT_INITIATED = 0x4127e8b2fbc996854e6c019b71c15280dc22073ff1de294067d0ac9bb0090e07; // not-a-key: event topic
    uint8 internal constant INDEX = 2;

    ArcusGateway internal arcus;
    LighterGateway internal lighter;

    function setUp() public {
        if (!_fork()) return;
        arcus = new ArcusGateway{salt: SALT}(IArcusBridgeVault(ARCUS_BRIDGE), USDG, IVaultFactory(_predictFactory()));
        lighter = new LighterGateway{salt: SALT}(ILighter(LIGHTER), USDG, IVaultFactory(_predictFactory()));
        address[] memory venues = new address[](2);
        (venues[0], venues[1]) = (address(arcus), address(lighter));
        _deployCore(new address[](0), venues, 100);
        assertEq(address(factory), _predictFactory(), "factory address prediction");
        avm.startPrank(owner);
        vault.setVenueAccount(address(arcus), arcus.encodeAccount(owner, INDEX));
        vault.setVenueAccount(address(lighter), bytes32(bytes20(owner)));
        avm.stopPrank();
    }

    function test_fork_arcus_config_facts() public onFork {
        (bool usdgAllowed,) = IArcusBridgeVault(ARCUS_BRIDGE).depositConfig(USDG);
        (bool spyAllowed, uint256 spyMin) = IArcusBridgeVault(ARCUS_BRIDGE).depositConfig(SPY);
        assertFalse(usdgAllowed, "USDG on-chain deposit is allowed now: revisit D22");
        assertTrue(spyAllowed, "SPY not allowed");
        assertGt(spyMin, 0, "SPY minimum");
        assertEq(uint256(IArcusBridgeVault(ARCUS_BRIDGE).depositExpiryPeriod()), 345_600, "expiry period");
    }

    function test_fork_arcus_documented_entry_needs_owner_as_sender() public onFork {
        // why the gateway cannot use initiateDeposit: it reverts NotOwner(sender, owner) for any third party
        ForkDeal.deal(SPY, address(this), 1e16);
        IERC20Min(SPY).approve(ARCUS_BRIDGE, 1e16);
        (bool ok, bytes memory err) = ARCUS_BRIDGE.call(
            abi.encodeCall(IArcusBridgeVault.initiateDeposit, (owner, uint16(0), SPY, 1e16))
        );
        assertFalse(ok, "third-party initiateDeposit succeeded");
        assertEq(bytes4(err), bytes4(0x23295f0e), "not NotOwner(address,address)");
    }

    function test_fork_arcus_deposit_spy() public onFork {
        ForkDeal.deal(SPY, address(vault), 1e17);
        avm.recordLogs();
        avm.prank(agent);
        vault.fundVenue(address(arcus), SPY, 1e16);
        AdapterVm.Log[] memory logs = avm.getRecordedLogs();

        uint64 id;
        bool seen;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter != ARCUS_BRIDGE || logs[i].topics[0] != DEPOSIT_INITIATED) continue;
            seen = true;
            id = uint64(uint256(logs[i].topics[1]));
            assertEq(address(uint160(uint256(logs[i].topics[2]))), address(arcus), "sender is not the gateway");
            assertEq(address(uint160(uint256(logs[i].topics[3]))), owner, "deposit owner is not the vault owner");
            (uint256 idx, address token, uint256 amt,, address cancelRecipient, bool flag) =
                abi.decode(logs[i].data, (uint256, address, uint256, uint256, address, bool));
            assertEq(idx, INDEX, "subaccount index");
            assertEq(token, SPY, "token");
            assertEq(amt, 1e16, "amount");
            assertEq(cancelRecipient, owner, "refund would not go to the owner");
            assertFalse(flag, "flag differs from the documented entry");
        }
        assertTrue(seen, "no DepositInitiated");
        assertEq(_bal(SPY, address(arcus)), 0, "gateway holds SPY");
        assertEq(IERC20Min(SPY).allowance(address(arcus), ARCUS_BRIDGE), 0, "gateway allowance");
        assertEq(_bal(SPY, address(vault)), 9e16, "vault paid the wrong amount");

        // pending: before expiry nobody can cancel; after it only the owner can, and the SPY returns to the owner
        avm.prank(owner);
        (bool early,) = ARCUS_BRIDGE.call(abi.encodeCall(IArcusBridgeVault.cancelDeposit, (id)));
        assertFalse(early, "cancelled before expiry");
        avm.warp(block.timestamp + 345_601);
        avm.prank(address(arcus));
        (bool byGateway,) = ARCUS_BRIDGE.call(abi.encodeCall(IArcusBridgeVault.cancelDeposit, (id)));
        assertFalse(byGateway, "gateway could reclaim");
        avm.prank(address(vault));
        (bool byVault,) = ARCUS_BRIDGE.call(abi.encodeCall(IArcusBridgeVault.cancelDeposit, (id)));
        assertFalse(byVault, "vault could reclaim");
        uint256 before = _bal(SPY, owner);
        avm.prank(owner);
        IArcusBridgeVault(ARCUS_BRIDGE).cancelDeposit(id);
        assertEq(_bal(SPY, owner) - before, 1e16, "refund did not reach the owner");
        assertEq(_bal(SPY, address(arcus)), 0, "gateway received the refund");
    }

    function test_fork_arcus_refuses_usdg() public onFork {
        _dealUsdg(address(vault), 100e6);
        avm.prank(agent);
        avm.expectRevert(ArcusGateway.UsdgNotOnChain.selector);
        vault.fundVenue(address(arcus), USDG, 10e6);
    }

    function test_fork_lighter_deposit() public onFork {
        assertEq(uint256(ILighter(LIGHTER).tokenToAssetIndex(USDG)), 3, "USDG asset index");
        _dealUsdg(address(vault), 100e6);
        uint256 before = _bal(USDG, LIGHTER);
        avm.recordLogs();
        avm.prank(agent);
        vault.fundVenue(address(lighter), USDG, 5e6);
        AdapterVm.Log[] memory logs = avm.getRecordedLogs();
        assertEq(_bal(USDG, LIGHTER) - before, 5e6, "Lighter did not receive 5 USDG");
        assertEq(_bal(USDG, address(lighter)), 0, "gateway holds USDG");
        bool credited;
        bytes32 ownerWord = bytes32(uint256(uint160(owner)));
        for (uint256 i; i < logs.length && !credited; i++) {
            if (logs[i].emitter != LIGHTER) continue;
            for (uint256 t = 1; t < logs[i].topics.length; t++) if (logs[i].topics[t] == ownerWord) credited = true;
            bytes memory d = logs[i].data;
            for (uint256 w; w + 32 <= d.length; w += 32) {
                bytes32 word;
                assembly ("memory-safe") {
                    word := mload(add(add(d, 32), w))
                }
                if (word == ownerWord) credited = true;
            }
        }
        assertTrue(credited, "no Lighter event names the vault owner");
    }

    function test_fork_lighter_min_amount() public onFork {
        _dealUsdg(address(vault), 100e6);
        avm.prank(agent);
        avm.expectRevert(LighterGateway.BelowMinimum.selector);
        vault.fundVenue(address(lighter), USDG, 999_999);
    }
}
