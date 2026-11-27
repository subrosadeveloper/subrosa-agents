// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AgentFixture} from "./utils/AgentFixture.sol";
import {AgentVault} from "../src/AgentVault.sol";
import {AgentVaultFactory} from "../src/AgentVaultFactory.sol";

interface VmEtch {
    function etch(address target, bytes calldata code) external;
}

/// @dev a contract wallet with one signer key, answering ERC-1271 the way a multisig does
contract Wallet1271 {
    address public immutable signer;

    constructor(address s) {
        signer = s;
    }

    function isValidSignature(bytes32 digest, bytes calldata sig) external view returns (bytes4) {
        (bytes32 r, bytes32 s, uint8 v) = abi.decode(sig, (bytes32, bytes32, uint8));
        return ecrecover(digest, v, r, s) == signer ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
}

/// @dev code with no ERC-1271 at all (stands in for delegated code on a key account)
contract NoSig {}

contract Factory1271Test is AgentFixture {
    uint256 internal signerPk = 0x51697;
    Wallet1271 internal wallet;
    AgentVault internal wv;

    function setUp() public override {
        super.setUp();
        wallet = new Wallet1271(vm.addr(signerPk));
        vm.prank(address(wallet));
        wv = AgentVault(factory.open(keccak256("safe-strategy"), _policy()));
        usdc.mint(address(wv), 500e6);
    }

    function _withdrawHash(address v, address who, uint256 deadline) internal view returns (bytes32) {
        return factory.digest(
            keccak256(
                abi.encode(
                    factory.WITHDRAW_TYPEHASH(), v, address(usdc), who, type(uint256).max, factory.nonces(who), deadline
                )
            )
        );
    }

    function test_contract_owner_signs_by_1271() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 d = _withdrawHash(address(wv), address(wallet), deadline);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerPk, d);
        bytes memory good = abi.encode(r, s, v); // the wallet's own format (96 bytes), not a 65-byte signature
        (v, r, s) = vm.sign(0xBADBAD, d);
        bytes memory bad = abi.encode(r, s, v);

        vm.prank(relayer);
        vm.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.withdrawBySig(address(wv), address(usdc), address(wallet), type(uint256).max, deadline, bad);

        vm.prank(relayer);
        factory.withdrawBySig(address(wv), address(usdc), address(wallet), type(uint256).max, deadline, good);
        assertEq(usdc.balanceOf(address(wallet)), 500e6, "the wallet withdrew everything by signature");

        vm.expectRevert(AgentVaultFactory.BadSigner.selector); // no replay: the nonce moved
        factory.withdrawBySig(address(wv), address(usdc), address(wallet), type(uint256).max, deadline, good);
    }

    function test_key_owner_with_delegated_code_keeps_signed_exit() public {
        // the fixture's owner is a plain key; give its address code that knows nothing of ERC-1271
        VmEtch(address(vm)).etch(owner, address(new NoSig()).code);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sig(ownerPk, _withdrawHash(address(vault), owner, deadline));
        bytes memory forged = _sig(0xBADBAD, _withdrawHash(address(vault), owner, deadline));
        vm.prank(relayer);
        vm.expectRevert(AgentVaultFactory.BadSigner.selector);
        factory.withdrawBySig(address(vault), address(usdc), owner, type(uint256).max, deadline, forged);
        vm.prank(relayer);
        factory.withdrawBySig(address(vault), address(usdc), owner, type(uint256).max, deadline, sig);
        assertEq(usdc.balanceOf(address(vault)), 0, "the key's own signature still exits");
    }

    function test_eip712Domain_matches_the_separator() public view {
        (
            bytes1 fields,
            string memory name,
            string memory version,
            uint256 chainId,
            address verifyingContract,
            bytes32 salt,
            uint256[] memory extensions
        ) = factory.eip712Domain();
        assertEq(uint256(uint8(fields)), 0x0f, "fields");
        assertEq(keccak256(bytes(name)), keccak256("Agent Vaults"), "name");
        assertEq(keccak256(bytes(version)), keccak256("1"), "version");
        assertEq(chainId, block.chainid, "chain");
        assertEq(verifyingContract, address(factory), "contract");
        assertEq(salt, bytes32(0), "salt");
        assertEq(extensions.length, 0, "extensions");
        bytes32 sep = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256(bytes(name)),
                keccak256(bytes(version)),
                chainId,
                verifyingContract
            )
        );
        assertEq(sep, factory.DOMAIN_SEPARATOR(), "the reported domain is the one signatures use");
    }
}
