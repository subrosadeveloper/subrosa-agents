// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IElysiumCoreWriter} from "./IElysiumCoreWriter.sol";

/// @title  ElysiumCoreWriterStub
/// @notice Stand-in for the ElysiumCoreWriter predeploy (B:278: "initially stubbed against Hyperliquid API in the
///         enclave; swap to the real predeploy once the ArbOS upgrade lands"). It routes nothing: it records
///         bindings, emits the intent stream the keeper reads and holds only the callback gas escrow (HYPE, B:181),
///         never trading funds; the vault's exit path never touches it. Used by tests and the testnet
///         round trip; never a source of truth for balances.
contract ElysiumCoreWriterStub is IElysiumCoreWriter {
    struct Binding {
        address hlAccount;
        address registrar;
    }

    mapping(address master => Binding) internal _binding;
    mapping(address master => uint64) public lastNonce;
    mapping(address master => mapping(uint64 nonce => bool)) public settled;
    /// @notice Free callback escrow per master, and the part each open intent reserved.
    mapping(address master => uint256) public escrow;
    mapping(address master => mapping(uint64 nonce => uint256)) public reserved;
    /// @notice Gas reserved for one callback (stub value; the predeploy sets its own).
    uint256 public constant CALLBACK_RESERVE = 0.001 ether;
    /// @notice After this long unsettled, the master may take an intent's reserve back to free escrow (the registrar
    ///         is gone or never answers); that nonce can then never be settled.
    uint256 public constant RECLAIM_AFTER = 7 days;
    mapping(address master => mapping(uint64 nonce => uint64)) public emittedAt;
    uint256 private _lock = 1;

    error AlreadyBound();
    error BadBinding();
    error NotBound();
    error NotRegistrar();
    error UnknownNonce();
    error AlreadySettled();
    error NoEscrow();
    error PayFailed();
    error Reentry();
    error TooEarly();

    event ReserveReclaimed(address indexed master, uint64 indexed nonce, uint256 amount);

    modifier nonReentrant() {
        if (_lock != 1) revert Reentry();
        _lock = 2;
        _;
        _lock = 1;
    }

    function bindAccount(address hlAccount, address registrar) external {
        if (hlAccount == address(0) || registrar == address(0)) revert BadBinding();
        if (_binding[msg.sender].hlAccount != address(0)) revert AlreadyBound();
        _binding[msg.sender] = Binding(hlAccount, registrar);
        emit AccountBound(msg.sender, hlAccount, registrar);
    }

    function emitIntent(bytes calldata action) external returns (uint64 nonce) {
        address hl = _binding[msg.sender].hlAccount;
        if (hl == address(0)) revert NotBound();
        uint256 free = escrow[msg.sender];
        if (free < CALLBACK_RESERVE) revert NoEscrow();
        nonce = ++lastNonce[msg.sender];
        escrow[msg.sender] = free - CALLBACK_RESERVE;
        reserved[msg.sender][nonce] = CALLBACK_RESERVE;
        emittedAt[msg.sender][nonce] = uint64(block.timestamp);
        emit Intent(msg.sender, nonce, hl, action);
    }

    function settle(address master, uint64 nonce, bool ok, uint256 costWei) external nonReentrant {
        address registrar = _binding[master].registrar;
        if (registrar == address(0) || registrar != msg.sender) revert NotRegistrar();
        if (nonce == 0 || nonce > lastNonce[master]) revert UnknownNonce();
        if (settled[master][nonce]) revert AlreadySettled();
        settled[master][nonce] = true;
        uint256 r = reserved[master][nonce];
        uint256 paid = costWei < r ? costWei : r;
        reserved[master][nonce] = 0;
        escrow[master] += r - paid;
        emit IntentSettled(master, nonce, ok);
        emit EscrowRefunded(master, nonce, paid, r - paid);
        if (paid > 0) {
            (bool sent,) = payable(registrar).call{value: paid}("");
            if (!sent) revert PayFailed();
        }
    }

    /// @notice The master takes back an unsettled intent's reserve after RECLAIM_AFTER; settle then reverts for it.
    function reclaimReserve(uint64 nonce) external nonReentrant {
        if (nonce == 0 || nonce > lastNonce[msg.sender]) revert UnknownNonce();
        if (settled[msg.sender][nonce]) revert AlreadySettled();
        if (block.timestamp < uint256(emittedAt[msg.sender][nonce]) + RECLAIM_AFTER) revert TooEarly();
        settled[msg.sender][nonce] = true;
        uint256 r = reserved[msg.sender][nonce];
        reserved[msg.sender][nonce] = 0;
        escrow[msg.sender] += r;
        emit ReserveReclaimed(msg.sender, nonce, r);
    }

    function fundEscrow(address master) external payable {
        escrow[master] += msg.value;
        emit EscrowFunded(master, msg.value);
    }

    function withdrawEscrow(address payable to, uint256 amount) external nonReentrant {
        escrow[msg.sender] -= amount; // reverts on underflow: only free escrow, never a reserve
        emit EscrowWithdrawn(msg.sender, to, amount);
        (bool sent,) = to.call{value: amount}("");
        if (!sent) revert PayFailed();
    }

    function bindingOf(address master) external view returns (address hlAccount, address registrar) {
        Binding memory b = _binding[master];
        return (b.hlAccount, b.registrar);
    }
}
