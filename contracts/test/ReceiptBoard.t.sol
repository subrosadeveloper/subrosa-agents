// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {TestBase} from "./utils/TestBase.sol";
import {ReceiptBoard} from "../src/ReceiptBoard.sol";

contract ReceiptBoardTest is TestBase {
    ReceiptBoard board;
    address admin = address(0x5AFE);
    address reporter = address(0xE7C1);
    bytes32 id;
    bytes32 constant ATT = keccak256("compose-hash-v1");

    function setUp() public {
        vm.warp(1_794_236_400);
        board = new ReceiptBoard();
        vm.prank(admin);
        id = board.openBook(keccak256("desk"), reporter, ATT, 2 days);
    }

    function _h(bytes32 a, bytes32 b) internal pure returns (bytes32) {
        return a < b ? keccak256(abi.encode(a, b)) : keccak256(abi.encode(b, a));
    }

    function test_post_and_verify_four_leaves() public {
        bytes32[4] memory tags = [keccak256("u1"), keccak256("u2"), keccak256("u3"), keccak256("u4")];
        bytes32[4] memory payloads = [keccak256("c1"), keccak256("c2"), keccak256("c3"), keccak256("c4")];
        bytes32[4] memory L;
        for (uint256 i; i < 4; ++i) {
            L[i] = board.leafOf(id, 1, tags[i], payloads[i]);
        }
        bytes32 n01 = _h(L[0], L[1]);
        bytes32 n23 = _h(L[2], L[3]);
        bytes32 root = _h(n01, n23);
        vm.prank(reporter);
        board.post(id, 1, root, keccak256("bundle"), 4);

        bytes32[] memory proof = new bytes32[](2);
        proof[0] = L[3];
        proof[1] = n01;
        assertTrue(board.verify(id, 1, tags[2], payloads[2], proof), "u3 in root");
        assertFalse(board.verify(id, 1, tags[2], keccak256("forged"), proof), "edited statement fails");
        assertFalse(board.verify(id, 2, tags[2], payloads[2], proof), "no epoch 2");
    }

    function test_leaf_bound_to_book_and_epoch() public {
        bytes32 a = board.leafOf(id, 1, keccak256("u"), keccak256("c"));
        assertTrue(a != board.leafOf(id, 2, keccak256("u"), keccak256("c")), "epoch");
        assertTrue(a != board.leafOf(bytes32(uint256(1)), 1, keccak256("u"), keccak256("c")), "book");
    }

    function test_epochs_sequential_and_reporter_only() public {
        vm.prank(admin);
        vm.expectRevert(ReceiptBoard.NotReporter.selector);
        board.post(id, 1, bytes32(uint256(1)), 0, 1);
        vm.prank(reporter);
        vm.expectRevert(ReceiptBoard.BadEpoch.selector);
        board.post(id, 2, bytes32(uint256(1)), 0, 1);
        vm.prank(reporter);
        board.post(id, 1, bytes32(uint256(1)), 0, 1);
        vm.prank(reporter);
        vm.expectRevert(ReceiptBoard.BadEpoch.selector); // no rewrite
        board.post(id, 1, bytes32(uint256(2)), 0, 1);
    }

    function test_rotation_is_public_and_delayed() public {
        address r2 = address(0xE7C2);
        vm.prank(attacker());
        vm.expectRevert(ReceiptBoard.NotAdmin.selector);
        board.queueRotation(id, r2, keccak256("v2"));
        vm.prank(admin);
        board.queueRotation(id, r2, keccak256("v2"));
        vm.warp(block.timestamp + 1 days);
        vm.expectRevert(ReceiptBoard.TooEarly.selector);
        board.applyRotation(id);
        vm.warp(block.timestamp + 1 days);
        board.applyRotation(id);
        (, address rep, bytes32 att,,) = board.books(id);
        assertEq(rep, r2, "rotated");
        assertEq(att, keccak256("v2"), "attestation");
    }

    function test_book_id_owned_by_admin() public {
        vm.prank(admin);
        vm.expectRevert(ReceiptBoard.Exists.selector);
        board.openBook(keccak256("desk"), reporter, ATT, 2 days);
        vm.prank(attacker()); // same salt, other admin: different book, can't squat
        bytes32 other = board.openBook(keccak256("desk"), attacker(), ATT, 2 days);
        assertTrue(other != id, "distinct");
    }

    function attacker() internal pure returns (address) {
        return address(0xBAD);
    }

    function test_admin_freezes_reporter_until_a_rotation_lands() public {
        vm.prank(reporter);
        board.post(id, 1, keccak256("r1"), keccak256("d1"), 1);

        vm.prank(address(0xBAD));
        vm.expectRevert(ReceiptBoard.NotAdmin.selector);
        board.freeze(id);
        vm.prank(reporter);
        vm.expectRevert(ReceiptBoard.NotAdmin.selector);
        board.freeze(id);

        vm.prank(admin);
        board.freeze(id); // instant
        assertTrue(board.frozen(id), "frozen");
        vm.prank(reporter);
        vm.expectRevert(ReceiptBoard.Frozen.selector);
        board.post(id, 2, keccak256("r2"), keccak256("d2"), 1);
        (bytes32 root,,,) = board.roots(id, 1);
        assertEq(root, keccak256("r1"), "posted roots are untouched");

        // the only way back is a rotation, in public, after the delay
        address next = address(0xE7C2);
        vm.prank(admin);
        board.queueRotation(id, next, keccak256("compose-hash-v2"));
        vm.prank(reporter);
        vm.expectRevert(ReceiptBoard.Frozen.selector);
        board.post(id, 2, keccak256("r2"), keccak256("d2"), 1);
        vm.warp(block.timestamp + 2 days);
        board.applyRotation(id);
        assertFalse(board.frozen(id), "a landed rotation lifts the freeze");
        vm.prank(next);
        board.post(id, 2, keccak256("r2"), keccak256("d2"), 1);
    }

    function test_rotation_delay_is_capped() public {
        uint64 maxD = board.MAX_ROTATION_DELAY();
        vm.startPrank(admin);
        vm.expectRevert(ReceiptBoard.BadDelay.selector);
        board.openBook(keccak256("too-long"), reporter, ATT, maxD + 1);
        board.openBook(keccak256("longest"), reporter, ATT, maxD); // the cap itself is allowed
        vm.stopPrank();
    }

    function test_admin_cancels_a_queued_rotation() public {
        address next = address(0xE7C2);
        vm.prank(admin);
        vm.expectRevert(ReceiptBoard.NotQueued.selector);
        board.cancelRotation(id);
        vm.prank(admin);
        board.queueRotation(id, next, keccak256("compose-hash-v2"));
        vm.prank(address(0xBAD));
        vm.expectRevert(ReceiptBoard.NotAdmin.selector);
        board.cancelRotation(id);
        vm.prank(admin);
        board.cancelRotation(id);
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(ReceiptBoard.NotQueued.selector);
        board.applyRotation(id);
        (, address rep,,,) = board.books(id);
        assertEq(rep, reporter, "reporter unchanged");
        vm.prank(reporter);
        board.post(id, 1, keccak256("r1"), keccak256("d1"), 1);
    }
}
