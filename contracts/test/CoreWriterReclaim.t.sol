// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {TestBase} from "./utils/TestBase.sol";
import {ElysiumCoreWriterStub} from "../src/hypercore/ElysiumCoreWriterStub.sol";

contract ReclaimMaster {
    ElysiumCoreWriterStub cw;

    constructor(ElysiumCoreWriterStub c) {
        cw = c;
    }

    function bind(address hl, address reg) external {
        cw.bindAccount(hl, reg);
    }

    function intent() external returns (uint64) {
        return cw.emitIntent(hex"01");
    }

    function reclaim(uint64 n) external {
        cw.reclaimReserve(n);
    }

    function withdraw(address payable to, uint256 a) external {
        cw.withdrawEscrow(to, a);
    }

    receive() external payable {}
}

/// Review fix (Low): a reserve was stranded for good when the registrar never settled. After RECLAIM_AFTER the master
/// takes it back to free escrow, and settle then reverts for that nonce.
contract CoreWriterReclaimTest is TestBase {
    ElysiumCoreWriterStub cw;
    ReclaimMaster a;
    ReclaimMaster b;
    address keeper = address(0x4EE9);
    uint256 R;

    function setUp() public {
        cw = new ElysiumCoreWriterStub();
        R = cw.CALLBACK_RESERVE();
        a = new ReclaimMaster(cw);
        b = new ReclaimMaster(cw);
        a.bind(address(0xA1), keeper);
        b.bind(address(0xB1), address(0xBEEF));
        vm.deal(address(this), 10 ether);
        cw.fundEscrow{value: 3 * R}(address(a));
        cw.fundEscrow{value: 3 * R}(address(b));
    }

    function test_poc_reserve_stranded_when_registrar_never_settles() public {
        a.intent();
        a.intent();
        a.intent();
        assertEq(cw.escrow(address(a)), 0, "free escrow 0");
        vm.expectRevert();
        a.withdraw(payable(address(0xD00D)), 1);
        // too early: the registrar still has its window
        vm.warp(block.timestamp + cw.RECLAIM_AFTER() - 1);
        vm.expectRevert(ElysiumCoreWriterStub.TooEarly.selector);
        a.reclaim(1);
        vm.warp(block.timestamp + 1);
        a.reclaim(1);
        a.reclaim(2);
        a.reclaim(3);
        assertEq(cw.escrow(address(a)), 3 * R, "all three reserves back to free escrow");
        assertEq(
            cw.reserved(address(a), 1) + cw.reserved(address(a), 2) + cw.reserved(address(a), 3), 0, "nothing stuck"
        );
        // settle can never pay out a reclaimed reserve, and a second reclaim is refused
        vm.prank(keeper);
        vm.expectRevert(ElysiumCoreWriterStub.AlreadySettled.selector);
        cw.settle(address(a), 2, true, R);
        vm.expectRevert(ElysiumCoreWriterStub.AlreadySettled.selector);
        a.reclaim(2);
        a.withdraw(payable(address(0xD00D)), 3 * R);
        assertEq(address(0xD00D).balance, 3 * R, "reclaimed escrow withdrawn");
        assertEq(cw.escrow(address(b)), 3 * R, "B untouched");
    }

    function test_reclaim_refuses_unknown_settled_and_other_masters_nonces() public {
        uint64 n = a.intent();
        vm.expectRevert(ElysiumCoreWriterStub.UnknownNonce.selector);
        a.reclaim(0);
        vm.expectRevert(ElysiumCoreWriterStub.UnknownNonce.selector);
        a.reclaim(n + 1);
        vm.expectRevert(ElysiumCoreWriterStub.UnknownNonce.selector);
        b.reclaim(n); // B has emitted nothing: A's nonce is not B's
        vm.prank(keeper);
        cw.settle(address(a), n, true, R / 4);
        vm.warp(block.timestamp + cw.RECLAIM_AFTER());
        vm.expectRevert(ElysiumCoreWriterStub.AlreadySettled.selector);
        a.reclaim(n);
        assertEq(cw.escrow(address(a)), 3 * R - R / 4, "settled refund only");
    }
}
