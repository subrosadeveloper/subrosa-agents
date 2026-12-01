// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title  IElysiumCoreWriter
/// @notice The keeper's intent stream (T:52, P:28): the open interface any user can read to run their own keeper if
///         Subrosa's goes dark. A master binds its HyperCore account once, naming the keeper as registrar (B:73);
///         every trade intent of that master is an `Intent` event with a per-master nonce, and the registrar's
///         callback settles each nonce exactly once (callback dedupe by nonce, B:254). Bindings are keyed by master,
///         never claimed globally by HyperCore account, so nobody can block a master by binding its account first;
///         a keeper acts only for masters it serves and checks the HyperCore approval itself. The ABI is published at
///         contracts/abi/IElysiumCoreWriter.json.
interface IElysiumCoreWriter {
    event AccountBound(address indexed master, address indexed hlAccount, address indexed registrar);
    event Intent(address indexed master, uint64 indexed nonce, address indexed hlAccount, bytes action);
    event IntentSettled(address indexed master, uint64 indexed nonce, bool ok);
    /// @notice The callback gas escrow (B:181 "pre-funded HYPE gas escrow", B:282 "callback with escrow refund").
    event EscrowFunded(address indexed master, uint256 amount);
    event EscrowRefunded(address indexed master, uint64 indexed nonce, uint256 paid, uint256 refunded);
    event EscrowWithdrawn(address indexed master, address indexed to, uint256 amount);

    /// @notice One-time per master: bind `hlAccount` and designate `registrar` (the keeper).
    function bindAccount(address hlAccount, address registrar) external;

    /// @notice A bound master emits one intent for its HyperCore account; returns the intent's nonce (from 1). Each
    ///         intent reserves the callback's gas from the master's escrow.
    function emitIntent(bytes calldata action) external returns (uint64 nonce);

    /// @notice The master's registrar reports the result of one intent; each nonce settles once. The registrar is
    ///         paid `costWei` (at most the reserve) and the rest of the reserve goes back to the master's escrow.
    function settle(address master, uint64 nonce, bool ok, uint256 costWei) external;

    /// @notice Anyone may top up a master's callback escrow (HYPE).
    function fundEscrow(address master) external payable;

    /// @notice The master takes back escrow no open intent has reserved.
    function withdrawEscrow(address payable to, uint256 amount) external;

    function bindingOf(address master) external view returns (address hlAccount, address registrar);
}
