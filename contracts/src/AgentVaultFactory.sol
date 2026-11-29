// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Policy} from "./libraries/AgentTypes.sol";
import {AgentVault} from "./AgentVault.sol";
import {AgentRegistry} from "./AgentRegistry.sol";
import {EIP712} from "./utils/EIP712.sol";
import {ECDSA} from "./libraries/ECDSA.sol";

/// @title  AgentVaultFactory
/// @notice Deterministic vault per (owner, salt): the address is known before the owner ever touches the chain,
///         so a fresh owner can be funded counterfactually. Every owner action also has a signed form that any
///         relayer can submit, so a fresh owner address never needs gas of its own (gas funding is a linkage leak).
///         A contract owner (a multisig) signs through ERC-1271.
///         The factory has no admin and no path to vault funds; it only forwards calls the owner signed.
contract AgentVaultFactory is EIP712 {
    AgentRegistry public immutable registry;
    address public immutable implementation;
    mapping(address owner => uint256) public nonces;

    bytes32 public constant POLICY_TYPEHASH = keccak256(
        "Policy(address agent,uint64 agentUntil,uint64 dayCapUsd6,uint64 maxTradeUsd6,uint16 maxSlippageBps)"
    );
    bytes32 public constant OPEN_TYPEHASH = keccak256(
        "Open(address owner,bytes32 salt,Policy policy,uint256 nonce,uint256 deadline)Policy(address agent,uint64 agentUntil,uint64 dayCapUsd6,uint64 maxTradeUsd6,uint16 maxSlippageBps)"
    );
    bytes32 public constant WITHDRAW_TYPEHASH =
        keccak256("Withdraw(address vault,address token,address to,uint256 amount,uint256 nonce,uint256 deadline)");
    bytes32 public constant REVOKE_TYPEHASH = keccak256("Revoke(address vault,uint256 nonce,uint256 deadline)");
    bytes32 public constant BIND_TYPEHASH =
        keccak256("BindHyperCore(address vault,address hlAccount,address registrar,uint256 nonce,uint256 deadline)");
    bytes32 public constant SET_VENUE_ACCOUNT_TYPEHASH =
        keccak256("SetVenueAccount(address vault,address venue,bytes32 account,uint256 nonce,uint256 deadline)");

    bytes32 public constant SET_POLICY_TYPEHASH = keccak256(
        "SetPolicy(address vault,Policy policy,uint256 nonce,uint256 deadline)Policy(address agent,uint64 agentUntil,uint64 dayCapUsd6,uint64 maxTradeUsd6,uint16 maxSlippageBps)"
    );

    /// @dev ERC-1271: isValidSignature(bytes32,bytes) selector, which is also the value it returns for "valid".
    bytes4 internal constant ERC1271_MAGIC = 0x1626ba7e;

    error Expired();
    error BadSigner();
    error NotVault();

    event VaultOpened(address indexed vault, address indexed owner, bytes32 salt);
    event NonceInvalidated(address indexed owner, uint256 nonce);

    mapping(address => address) public ownerOf; // vault => owner (zero if not ours)

    constructor(AgentRegistry registry_) EIP712("Agent Vaults", "1") {
        registry = registry_;
        implementation = address(new AgentVault());
    }

    // ───────────────────────────── open ─────────────────────────────

    function open(bytes32 salt, Policy calldata p) external returns (address) {
        return _open(msg.sender, salt, p);
    }

    function openBySig(address owner, bytes32 salt, Policy calldata p, uint256 deadline, bytes calldata sig)
        external
        returns (address)
    {
        bytes32 ph = policyHash(p);
        _check(owner, keccak256(abi.encode(OPEN_TYPEHASH, owner, salt, ph, nonces[owner]++, deadline)), deadline, sig);
        return _open(owner, salt, p);
    }

    function policyHash(Policy calldata p) public pure returns (bytes32) {
        return
            keccak256(
                abi.encode(POLICY_TYPEHASH, p.agent, p.agentUntil, p.dayCapUsd6, p.maxTradeUsd6, p.maxSlippageBps)
            );
    }

    function vaultOf(address owner, bytes32 salt) public view returns (address predicted) {
        bytes32 s = keccak256(abi.encode(owner, salt));
        bytes32 codeHash = keccak256(_initCode());
        predicted = address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), s, codeHash)))));
    }

    // ───────────────────────────── gasless owner actions ─────────────────────────────

    /// @notice Owner-signed withdrawal any relayer can submit. Same power as AgentVault.withdraw, nothing more.
    function withdrawBySig(
        address vault,
        address token,
        address to,
        uint256 amount,
        uint256 deadline,
        bytes calldata sig
    ) external {
        address owner = _ownerOf(vault);
        _check(
            owner,
            keccak256(abi.encode(WITHDRAW_TYPEHASH, vault, token, to, amount, nonces[owner]++, deadline)),
            deadline,
            sig
        );
        AgentVault(vault).withdraw(token, to, amount);
    }

    function revokeBySig(address vault, uint256 deadline, bytes calldata sig) external {
        address owner = _ownerOf(vault);
        _check(owner, keccak256(abi.encode(REVOKE_TYPEHASH, vault, nonces[owner]++, deadline)), deadline, sig);
        AgentVault(vault).revoke();
    }

    /// @notice Owner-signed policy change any relayer can submit: rotate the agent key, extend or shorten its
    ///         expiry, change the caps. Same power as AgentVault.setPolicy, nothing more; the whole policy is bound
    ///         by the signature.
    function setPolicyBySig(address vault, Policy calldata p, uint256 deadline, bytes calldata sig) external {
        address owner = _ownerOf(vault);
        bytes32 ph = policyHash(p);
        _check(owner, keccak256(abi.encode(SET_POLICY_TYPEHASH, vault, ph, nonces[owner]++, deadline)), deadline, sig);
        AgentVault(vault).setPolicy(p);
    }

    /// @notice Owner-signed venue account any relayer can submit (B:80). Same power as AgentVault.setVenueAccount,
    ///         nothing more; venue and account are both bound by the signature, so a relayer cannot redirect margin.
    function setVenueAccountBySig(address vault, address venue, bytes32 account, uint256 deadline, bytes calldata sig)
        external
    {
        address owner = _ownerOf(vault);
        _check(
            owner,
            keccak256(abi.encode(SET_VENUE_ACCOUNT_TYPEHASH, vault, venue, account, nonces[owner]++, deadline)),
            deadline,
            sig
        );
        AgentVault(vault).setVenueAccount(venue, account);
    }

    /// @notice Owner-signed HyperCore binding any relayer can submit (D47). Same power as
    ///         AgentVault.bindHyperCoreAccount, nothing more; (0, 0) clears it.
    function bindHyperCoreAccountBySig(
        address vault,
        address hlAccount,
        address registrar,
        uint256 deadline,
        bytes calldata sig
    ) external {
        address owner = _ownerOf(vault);
        _check(
            owner,
            keccak256(abi.encode(BIND_TYPEHASH, vault, hlAccount, registrar, nonces[owner]++, deadline)),
            deadline,
            sig
        );
        AgentVault(vault).bindHyperCoreAccount(hlAccount, registrar);
    }

    /// @notice The caller burns their current nonce: any action they signed with it and have not yet seen
    ///         submitted can no longer be used.
    function invalidateNonce() external {
        emit NonceInvalidated(msg.sender, nonces[msg.sender]++);
    }

    function digest(bytes32 structHash) external view returns (bytes32) {
        return _hashTypedData(structHash);
    }

    // ───────────────────────────── internals ─────────────────────────────

    function _open(address owner, bytes32 salt, Policy calldata p) internal returns (address vault) {
        bytes memory code = _initCode();
        bytes32 s = keccak256(abi.encode(owner, salt));
        assembly ("memory-safe") {
            vault := create2(0, add(code, 0x20), mload(code), s)
        }
        require(vault != address(0), "exists");
        ownerOf[vault] = owner;
        AgentVault(vault).init(owner, registry, p);
        emit VaultOpened(vault, owner, salt);
    }

    function _ownerOf(address vault) internal view returns (address o) {
        o = ownerOf[vault];
        if (o == address(0)) revert NotVault();
    }

    function _check(address owner, bytes32 structHash, uint256 deadline, bytes calldata sig) internal view {
        if (block.timestamp > deadline) revert Expired();
        bytes32 d = _hashTypedData(structHash);
        if (owner.code.length == 0) {
            if (ECDSA.recover(d, sig) != owner) revert BadSigner();
            return;
        }
        // The owner has code: a contract wallet (a Safe), or a key that carries delegated code. The key's own
        // signature is still accepted first, so delegated code can never take a key owner's signed exit away;
        // otherwise the wallet is asked (ERC-1271).
        if (ECDSA.tryRecover(d, sig) == owner) return;
        (bool ok, bytes memory ret) = owner.staticcall(abi.encodeWithSelector(ERC1271_MAGIC, d, sig));
        if (!ok || ret.length != 32 || abi.decode(ret, (bytes32)) != bytes32(ERC1271_MAGIC)) revert BadSigner();
    }

    /// @dev EIP-1167 minimal proxy init code for `implementation`.
    function _initCode() internal view returns (bytes memory) {
        return abi.encodePacked(
            hex"3d602d80600a3d3981f3363d3d373d3d3d363d73", implementation, hex"5af43d82803e903d91602b57fd5bf3"
        );
    }
}
