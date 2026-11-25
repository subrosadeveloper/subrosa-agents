// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Policy, Asset, IAgentAdapter, IVenueGateway} from "./libraries/AgentTypes.sol";
import {SafeTransferLib} from "./libraries/SafeTransferLib.sol";
import {IERC20} from "./interfaces/IERC20.sol";
import {AgentRegistry} from "./AgentRegistry.sol";

/// @title  AgentVault
/// @notice One vault per (owner, strategy). The owner is a fresh address the user controls; the agent is a
///         trade-only key (normally sealed in an attested TEE) that can do exactly two things:
///           1. swap between listed assets through a listed adapter, inside the owner's policy, and
///           2. move margin into a venue account the OWNER picked.
///         It can never send funds anywhere else. The owner can withdraw everything at any time, with or without
///         the agent, and revoke the agent in one call. Nobody else (brand, registry, factory) has a path to funds.
/// @dev    Deployed as an EIP-1167 clone by AgentVaultFactory; storage-only, no immutables.
contract AgentVault {
    using SafeTransferLib for address;

    address public owner;
    address public factory;
    AgentRegistry public registry;
    Policy public policy;
    uint64 public dayIndex;
    uint64 public dayUsedUsd6;
    uint8 private _lock; // 0 = not initialised, 1 = idle, 2 = entered
    mapping(address venue => bytes32 account) public venueAccount;

    error AlreadyInit();
    error NotOwner();
    error NotAgent();
    error AgentExpired();
    error NotAdapter();
    error NotVenue();
    error NoVenueAccount();
    error TradeTooLarge();
    error DayCapHit();
    error Slippage();
    error OverPull();
    error SameToken();
    error Reentered();
    error ZeroAmount();
    error BadPolicy();
    error OverReturn();
    error ApproveFailed();
    error EthTransferFailed();

    event PolicySet(address indexed agent, uint64 agentUntil, uint64 dayCapUsd6, uint64 maxTradeUsd6, uint16 slipBps);
    event AgentRevoked();
    event VenueAccountSet(address indexed venue, bytes32 account);
    event Swapped(address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut);
    event VenueFunded(address indexed venue, address indexed token, uint256 amount);
    event Withdrawn(address indexed token, address indexed to, uint256 amount);
    event EthWithdrawn(address indexed to, uint256 amount);

    modifier nonReentrant() {
        if (_lock != 1) revert Reentered();
        _lock = 2;
        _;
        _lock = 1;
    }

    modifier onlyOwnerOrFactory() {
        if (msg.sender != owner && msg.sender != factory) revert NotOwner();
        _;
    }

    /// @dev Locks the implementation itself; clones start with _lock = 0 and are initialised by the factory.
    constructor() {
        _lock = 1;
    }

    function init(address owner_, AgentRegistry registry_, Policy calldata p) external {
        if (_lock != 0) revert AlreadyInit();
        _lock = 1;
        owner = owner_;
        factory = msg.sender;
        registry = registry_;
        _setPolicy(p);
    }

    // ───────────────────────────── owner ─────────────────────────────
    // Calls arriving from the factory carry an owner signature the factory already checked (gasless relays).

    function setPolicy(Policy calldata p) external onlyOwnerOrFactory {
        _setPolicy(p);
    }

    /// @notice Kill the agent key now. Funds stay put; the owner can withdraw whenever.
    function revoke() external onlyOwnerOrFactory {
        policy.agent = address(0);
        policy.agentUntil = 0;
        emit AgentRevoked();
    }

    /// @notice Where venue margin for `venue` must land: the owner's own account there. bytes32(0) disables it.
    function setVenueAccount(address venue, bytes32 account) external onlyOwnerOrFactory {
        venueAccount[venue] = account;
        emit VenueAccountSet(venue, account);
    }

    /// @notice Exit is never gated: no pause, no registry check, no delay, no agent involvement.
    function withdraw(address token, address to, uint256 amount) external onlyOwnerOrFactory nonReentrant {
        if (amount == type(uint256).max) amount = IERC20(token).balanceOf(address(this));
        token.safeTransfer(to, amount);
        emit Withdrawn(token, to, amount);
    }

    /// @notice Native ETH that reached this address (sent before the vault was opened, or forced in) goes out to
    ///         where the owner says. The vault never uses ETH and has no way to receive it once opened; this only
    ///         makes sure such ETH is not stuck. Owner only, like `withdraw`: the agent has no path to it.
    function withdrawEth(address to, uint256 amount) external onlyOwnerOrFactory nonReentrant {
        if (amount == type(uint256).max) amount = address(this).balance;
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert EthTransferFailed();
        emit EthWithdrawn(to, amount);
    }

    // ───────────────────────────── agent ─────────────────────────────

    /// @notice Swap `amountIn` of `tokenIn` for `tokenOut` through a listed adapter. The vault values the input
    ///         with the registry oracle, enforces per-trade and per-day caps, and sets its own minimum output from
    ///         the oracle and the owner's slippage bound; the agent cannot loosen any of it.
    function swap(address adapter, address tokenIn, address tokenOut, uint256 amountIn, bytes calldata data)
        external
        nonReentrant
        returns (uint256 got)
    {
        _onlyLiveAgent();
        if (!registry.isAdapter(adapter)) revert NotAdapter();
        if (tokenIn == tokenOut) revert SameToken();
        if (amountIn == 0) revert ZeroAmount();

        uint256 usdIn = registry.valueUsd6(tokenIn, amountIn); // reverts: unlisted / stale / corporate action
        _spend(usdIn);
        uint256 minOut = registry.amountForUsd6(tokenOut, (usdIn * (10_000 - policy.maxSlippageBps)) / 10_000);
        if (minOut == 0) revert Slippage();

        uint256 inBefore = IERC20(tokenIn).balanceOf(address(this));
        uint256 outBefore = IERC20(tokenOut).balanceOf(address(this));
        _approve(tokenIn, adapter, amountIn);
        IAgentAdapter(adapter).swap(tokenIn, tokenOut, amountIn, minOut, address(this), data);
        _approve(tokenIn, adapter, 0);

        uint256 inAfter = IERC20(tokenIn).balanceOf(address(this));
        // An adapter that hands back more of the input than it took is not a swap: refuse it by name.
        if (inAfter > inBefore) revert OverReturn();
        // slither-disable-next-line reentrancy-balance (both balances re-read under nonReentrant; approval reset to 0)
        if (inBefore - inAfter > amountIn) revert OverPull();
        got = IERC20(tokenOut).balanceOf(address(this)) - outBefore;
        // slither-disable-next-line reentrancy-balance (both balances re-read under nonReentrant; approval reset to 0)
        if (got < minOut) revert Slippage();
        emit Swapped(tokenIn, tokenOut, inBefore - inAfter, got);
    }

    /// @notice Move margin to the owner's own account on a listed venue (e.g. a Lighter or Arcus deposit gateway).
    function fundVenue(address venue, address token, uint256 amount) external nonReentrant {
        _onlyLiveAgent();
        if (!registry.isVenue(venue)) revert NotVenue();
        bytes32 account = venueAccount[venue];
        if (account == bytes32(0)) revert NoVenueAccount();
        if (amount == 0) revert ZeroAmount();
        _spend(registry.valueUsd6(token, amount));

        uint256 before = IERC20(token).balanceOf(address(this));
        _approve(token, venue, amount);
        IVenueGateway(venue).deposit(token, amount, account);
        _approve(token, venue, 0);
        uint256 left = IERC20(token).balanceOf(address(this));
        if (left > before) revert OverReturn();
        // slither-disable-next-line reentrancy-balance (both balances re-read under nonReentrant; approval reset to 0)
        if (before - left > amount) revert OverPull();
        emit VenueFunded(venue, token, amount);
    }

    // ───────────────────────────── views ─────────────────────────────

    function agentLive() public view returns (bool) {
        return policy.agent != address(0) && block.timestamp <= policy.agentUntil;
    }

    /// @notice USD the agent can still move today.
    function headroomUsd6() external view returns (uint256) {
        uint64 today = uint64(block.timestamp / 1 days);
        uint256 used = today == dayIndex ? dayUsedUsd6 : 0;
        return used >= policy.dayCapUsd6 ? 0 : policy.dayCapUsd6 - used;
    }

    // ───────────────────────────── internals ─────────────────────────────

    function _onlyLiveAgent() internal view {
        if (msg.sender != policy.agent || policy.agent == address(0)) revert NotAgent();
        if (block.timestamp > policy.agentUntil) revert AgentExpired();
    }

    function _spend(uint256 usd6) internal {
        if (usd6 > policy.maxTradeUsd6) revert TradeTooLarge();
        uint64 today = uint64(block.timestamp / 1 days);
        uint256 used = today == dayIndex ? dayUsedUsd6 : 0;
        if (used + usd6 > policy.dayCapUsd6) revert DayCapHit();
        dayIndex = today;
        dayUsedUsd6 = uint64(used + usd6);
    }

    function _setPolicy(Policy calldata p) internal {
        if (p.maxSlippageBps > 2_000 || p.maxTradeUsd6 > p.dayCapUsd6) revert BadPolicy();
        policy = p;
        emit PolicySet(p.agent, p.agentUntil, p.dayCapUsd6, p.maxTradeUsd6, p.maxSlippageBps);
    }

    function _approve(address token, address spender, uint256 amount) internal {
        (bool ok, bytes memory ret) = token.call(abi.encodeWithSelector(0x095ea7b3, spender, amount));
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert ApproveFailed();
    }
}
