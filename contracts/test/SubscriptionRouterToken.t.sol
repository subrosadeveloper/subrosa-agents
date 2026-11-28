// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {vmx} from "./utils/VmExt.sol";
import {RouterBase} from "./SubscriptionRouter.t.sol";
import {IERC20} from "../src/interfaces/IERC20.sol";

/// @dev A 6-decimal token that keeps 1% of every transferFrom (what an upgrade of the bridged USDC could add), and
///      that records any EIP-3009 call so a test can show the router never makes one.
contract FeeToken {
    string public constant symbol = "USDC";
    uint8 public constant decimals = 6;
    uint256 public constant FEE_BPS = 100;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    uint256 public feesTaken;
    uint256 public eip3009Calls;

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
    }

    function approve(address s, uint256 a) external returns (bool) {
        allowance[msg.sender][s] = a;
        return true;
    }

    function transfer(address to, uint256 a) external returns (bool) {
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        return true;
    }

    function transferFrom(address from, address to, uint256 a) external returns (bool) {
        allowance[from][msg.sender] -= a;
        balanceOf[from] -= a;
        uint256 fee = (a * FEE_BPS) / 10_000;
        feesTaken += fee;
        balanceOf[to] += a - fee;
        return true;
    }

    function transferWithAuthorization(address, address, uint256, uint256, uint256, bytes32, uint8, bytes32, bytes32)
        external
    {
        eip3009Calls++;
    }

    function receiveWithAuthorization(address, address, uint256, uint256, uint256, bytes32, uint8, bytes32, bytes32)
        external
    {
        eip3009Calls++;
    }
}

/// @notice Review r1 P-E-01. The router moves USDC straight from the payer to the four payees and holds nothing. If
///         the bridged USDC ever took a fee on transfer, the payer is still charged exactly the quoted amount (never
///         more than maxAmount), the router still holds nothing, and the payees bear the fee (SECURITY.md, bridged
///         USDC). The router never uses EIP-3009 (the live token has no such function; it pays by allowance or permit).
contract SubscriptionRouterTokenTest is RouterBase {
    FeeToken internal fee;
    address internal payer = address(0xFA7E);
    bytes32 internal constant TAG = keccak256("fee-token-tag");

    function setUp() public {
        vmx.warp(1_794_236_400);
        fee = new FeeToken();
        _deploy(IERC20(address(fee)));
        fee.mint(payer, 1_000e6);
        vmx.prank(payer);
        fee.approve(address(router), type(uint256).max);
    }

    function _payees() internal view returns (uint256) {
        return fee.balanceOf(ops) + fee.balanceOf(treasury) + fee.balanceOf(perks) + fee.balanceOf(burnTo);
    }

    function test_fee_on_transfer_token_payer_charged_exactly_router_holds_nothing() public {
        uint256 before = fee.balanceOf(payer);
        vmx.prank(payer);
        router.pay(TAG, SOLO, 3, 57e6);
        assertEq(before - fee.balanceOf(payer), 57e6, "payer charged exactly the quote");
        assertEq(fee.balanceOf(address(router)), 0, "router holds nothing");
        assertEq(_payees() + fee.feesTaken(), 57e6, "every unit reached a payee or the token's fee");
        assertTrue(_payees() < 57e6, "the payees bear the fee");
        assertEq(uint256(router.paidUntil(TAG)), block.timestamp + 90 days, "paid time as quoted");
    }

    function testFuzz_fee_on_transfer_never_overcharges(uint8 periods) public {
        periods = uint8(1 + (periods % 12));
        uint256 quote = uint256(19e6) * periods;
        uint256 before = fee.balanceOf(payer);
        vmx.prank(payer);
        router.pay(TAG, SOLO, periods, quote);
        assertEq(before - fee.balanceOf(payer), quote, "payer charged exactly the quote");
        assertEq(fee.balanceOf(address(router)), 0, "router holds nothing");
    }

    function test_router_never_calls_eip3009() public {
        vmx.prank(payer);
        router.pay(TAG, PLUS, 1, 49e6);
        fee.mint(address(router), 5e6);
        vmx.prank(safe);
        router.rescue(address(fee), safe);
        assertEq(fee.eip3009Calls(), 0, "no EIP-3009 call");
        // and no path could make one: neither selector appears as a PUSH4 in the router's runtime code
        bytes memory code = address(router).code;
        bytes4[2] memory sels = [bytes4(0xe3ee160e), bytes4(0xef55bec6)]; // transferWithAuthorization, receiveWithAuthorization
        assertTrue(FeeToken.transferWithAuthorization.selector == sels[0], "selector");
        assertTrue(FeeToken.receiveWithAuthorization.selector == sels[1], "selector");
        for (uint256 k; k < 2; k++) {
            for (uint256 i; i + 4 < code.length; i++) {
                if (uint8(code[i]) != 0x63) continue; // PUSH4
                bytes4 w = bytes4(
                    bytes.concat(code[i + 1], code[i + 2], code[i + 3], code[i + 4])
                );
                assertTrue(w != sels[k], "EIP-3009 selector in the router");
            }
        }
    }
}
