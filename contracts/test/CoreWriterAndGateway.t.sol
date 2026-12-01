// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AgentFixture} from "./utils/AgentFixture.sol";
import {vmx} from "./utils/VmExt.sol";
import {AgentVault} from "../src/AgentVault.sol";
import {AgentRegistry} from "../src/AgentRegistry.sol";
import {ElysiumCoreWriterStub} from "../src/hypercore/ElysiumCoreWriterStub.sol";
import {IElysiumCoreWriter} from "../src/hypercore/IElysiumCoreWriter.sol";
import {DepositWalletGateway} from "../src/venues/DepositWalletGateway.sol";

/// @notice B:277 venue gateway crediting `account` only; B:278 ElysiumCoreWriter binding adapter stub; T:52 intent
///         stream (emission, callback dedupe by nonce).
contract CoreWriterAndGatewayTest is AgentFixture {
    ElysiumCoreWriterStub internal cw;
    address internal hl = address(0x41C0);
    address internal keeper = address(0x4EE9);

    function setUp() public override {
        super.setUp();
        cw = new ElysiumCoreWriterStub();
    }

    function test_bind_is_one_time_per_master() public {
        vmx.expectEmit(true, true, true, true);
        emit IElysiumCoreWriter.AccountBound(address(this), hl, keeper);
        cw.bindAccount(hl, keeper);
        (address a, address r) = cw.bindingOf(address(this));
        assertEq(a, hl, "account");
        assertEq(r, keeper, "registrar");
        vm.expectRevert(ElysiumCoreWriterStub.AlreadyBound.selector);
        cw.bindAccount(address(0x41C1), keeper);
        vm.expectRevert(ElysiumCoreWriterStub.BadBinding.selector);
        vm.prank(attacker);
        cw.bindAccount(address(0x41C2), address(0));
    }

    /// @dev Review finding CW-1 (griefing): binding must not claim a HyperCore account globally, or anyone could
    ///      bind a victim's account first and block the victim's one-time bind for good.
    function test_squatting_an_account_cannot_block_its_master() public {
        vm.prank(attacker);
        cw.bindAccount(hl, attacker);
        cw.bindAccount(hl, keeper); // the real master still binds
        (address a, address r) = cw.bindingOf(address(this));
        assertEq(a, hl, "account");
        assertEq(r, keeper, "registrar");
        cw.fundEscrow{value: 1 ether}(attacker);
        cw.fundEscrow{value: 1 ether}(address(this));
        vm.prank(attacker); // and the squatter cannot settle the real master's intents
        assertEq(cw.emitIntent(hex"01"), 1, "squatter has its own stream");
        cw.emitIntent(hex"01");
        vm.prank(attacker);
        vm.expectRevert(ElysiumCoreWriterStub.NotRegistrar.selector);
        cw.settle(address(this), 1, true, 0);
    }

    function test_intent_stream_nonces_and_callback_dedupe() public {
        vm.prank(attacker);
        vm.expectRevert(ElysiumCoreWriterStub.NotBound.selector);
        cw.emitIntent(hex"01");
        cw.bindAccount(hl, keeper);
        vm.expectRevert(ElysiumCoreWriterStub.NoEscrow.selector);
        cw.emitIntent(hex"01");
        cw.fundEscrow{value: 1 ether}(address(this));
        vmx.expectEmit(true, true, true, true);
        emit IElysiumCoreWriter.Intent(address(this), 1, hl, hex"01");
        assertEq(cw.emitIntent(hex"01"), 1, "first nonce");
        assertEq(cw.emitIntent(hex"02"), 2, "second nonce");

        vm.prank(attacker);
        vm.expectRevert(ElysiumCoreWriterStub.NotRegistrar.selector);
        cw.settle(address(this), 1, true, 0);
        vm.prank(keeper);
        vm.expectRevert(ElysiumCoreWriterStub.UnknownNonce.selector);
        cw.settle(address(this), 3, true, 0);
        vm.prank(keeper);
        cw.settle(address(this), 1, true, 0);
        vm.prank(keeper);
        vm.expectRevert(ElysiumCoreWriterStub.AlreadySettled.selector);
        cw.settle(address(this), 1, false, 0);
        assertTrue(cw.settled(address(this), 1), "nonce 1 settled");
        assertFalse(cw.settled(address(this), 2), "nonce 2 open");
    }

    /// @notice B:181 / B:282: each intent reserves its callback gas from the master's HYPE escrow; the settle pays the
    ///         registrar its cost (never more than the reserve) and refunds the rest; a duplicate callback pays nothing;
    ///         the master takes back only free escrow.
    function test_callback_escrow_pays_cost_and_refunds_the_rest() public {
        uint256 R = cw.CALLBACK_RESERVE();
        cw.bindAccount(hl, keeper);
        cw.fundEscrow{value: 3 * R}(address(this));
        cw.emitIntent(hex"01");
        cw.emitIntent(hex"02");
        assertEq(cw.escrow(address(this)), R, "two reserves taken");
        assertEq(cw.reserved(address(this), 1), R, "nonce 1 reserve");

        vm.prank(keeper);
        vmx.expectEmit(true, true, false, true);
        emit IElysiumCoreWriter.EscrowRefunded(address(this), 1, R / 4, R - R / 4);
        cw.settle(address(this), 1, true, R / 4);
        assertEq(keeper.balance, R / 4, "registrar paid its cost");
        assertEq(cw.escrow(address(this)), R + R - R / 4, "rest refunded to escrow");
        assertEq(cw.reserved(address(this), 1), 0, "reserve cleared");

        vm.prank(keeper);
        vm.expectRevert(ElysiumCoreWriterStub.AlreadySettled.selector);
        cw.settle(address(this), 1, true, R);
        assertEq(keeper.balance, R / 4, "a duplicate callback pays nothing");

        vm.prank(keeper);
        cw.settle(address(this), 2, false, 100 * R); // asks more than the reserve: capped
        assertEq(keeper.balance, R / 4 + R, "capped at the reserve");

        address payable out = payable(address(0xBEEF));
        uint256 free = cw.escrow(address(this));
        vm.expectRevert();
        cw.withdrawEscrow(out, free + 1);
        cw.withdrawEscrow(out, free);
        assertEq(out.balance, free, "free escrow back to the master's pick");
        assertEq(address(cw).balance, 0, "nothing left behind");
    }

    function test_deposit_wallet_gateway_credits_account_only() public {
        DepositWalletGateway gw = new DepositWalletGateway();
        vm.prank(safe);
        registry.queueVenue(address(gw));
        vm.warp(block.timestamp + 1 days);
        registry.applyVenue(address(gw));
        _refreshFeeds();
        address wallet = address(0xDE905);
        vm.prank(owner);
        vault.setVenueAccount(address(gw), bytes32(uint256(uint160(wallet))));
        vm.prank(agent);
        vault.fundVenue(address(gw), address(usdc), 1_000e6);
        assertEq(usdc.balanceOf(wallet), 1_000e6, "landed in the owner-set deposit wallet");
        assertEq(usdc.balanceOf(address(gw)), 0, "gateway holds nothing");
        assertEq(usdc.balanceOf(address(vault)), 19_000e6);

        // an account that is not a 20-byte address is refused, so nothing is sent to a truncated address
        vm.prank(owner);
        vault.setVenueAccount(address(gw), bytes32(type(uint256).max));
        vm.prank(agent);
        vm.expectRevert(DepositWalletGateway.BadAccount.selector);
        vault.fundVenue(address(gw), address(usdc), 1e6);
        // nobody can use the gateway to pull from a vault: it only moves the caller's own approved tokens
        vm.prank(attacker);
        vm.expectRevert();
        gw.deposit(address(usdc), 1e6, bytes32(uint256(uint160(attacker))));
    }

    function _refreshFeeds() internal {
        nvdaFeed.pushNow(200e8);
        tslaFeed.pushNow(400e8);
    }
}
