// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IElysiumCoreWriter} from "./IElysiumCoreWriter.sol";

/// @title  ElysiumCoreWriterStub
/// @notice Stand-in for the ElysiumCoreWriter predeploy (B:278: "initially stubbed against Hyperliquid API in the
///         enclave; swap to the real predeploy once the ArbOS upgrade lands"). It holds no funds and routes nothing:
///         it only records bindings and emits the intent stream the keeper reads. Used by tests and the testnet
///         round trip; never a source of truth for balances.
contract ElysiumCoreWriterStub is IElysiumCoreWriter {
    struct Binding {
        address hlAccount;
        address registrar;
    }

    mapping(address master => Binding) internal _binding;
    mapping(address master => uint64) public lastNonce;
    mapping(address master => mapping(uint64 nonce => bool)) public settled;

    error AlreadyBound();
    error BadBinding();
    error NotBound();
    error NotRegistrar();
    error UnknownNonce();
    error AlreadySettled();

    function bindAccount(address hlAccount, address registrar) external {
        if (hlAccount == address(0) || registrar == address(0)) revert BadBinding();
        if (_binding[msg.sender].hlAccount != address(0)) revert AlreadyBound();
        _binding[msg.sender] = Binding(hlAccount, registrar);
        emit AccountBound(msg.sender, hlAccount, registrar);
    }

    function emitIntent(bytes calldata action) external returns (uint64 nonce) {
        address hl = _binding[msg.sender].hlAccount;
        if (hl == address(0)) revert NotBound();
        nonce = ++lastNonce[msg.sender];
        emit Intent(msg.sender, nonce, hl, action);
    }

    function settle(address master, uint64 nonce, bool ok) external {
        address registrar = _binding[master].registrar;
        if (registrar == address(0) || registrar != msg.sender) revert NotRegistrar();
        if (nonce == 0 || nonce > lastNonce[master]) revert UnknownNonce();
        if (settled[master][nonce]) revert AlreadySettled();
        settled[master][nonce] = true;
        emit IntentSettled(master, nonce, ok);
    }

    function bindingOf(address master) external view returns (address hlAccount, address registrar) {
        Binding memory b = _binding[master];
        return (b.hlAccount, b.registrar);
    }
}
