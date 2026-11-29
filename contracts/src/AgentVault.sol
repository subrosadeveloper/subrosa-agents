// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Policy, Asset, IAgentAdapter, IVenueGateway} from "./libraries/AgentTypes.sol";
import {SafeTransferLib} from "./libraries/SafeTransferLib.sol";
import {IERC20} from "./interfaces/IERC20.sol";
import {AgentRegistry} from "./AgentRegistry.sol";

/// @title  AgentVault
/// @notice One vault per (owner, strategy). The owner is a fresh address the user controls; the agent is a
///         trade-only key (normally sealed in an attested TEE) that can do exactly two things, inside the owner's
///         policy: swap between listed assets through a listed adapter, and fund a listed venue gateway into the
///         account the OWNER set for that venue (B:67). It can never send funds anywhere else. The owner can
///         withdraw everything at any time, with or without the agent, and revoke the agent in one call. Nobody else (brand, registry, factory) has a path to funds.
/// @dev    Deployed as an EIP-1167 clone by AgentVaultFactory; storage-only, no immutables.
contract AgentVault {
    using SafeTransferLib for address;

    address public owner;
    address public factory;
    AgentRegistry public registry;
    Policy public policy;
    /// @notice The day cap is a rolling one: what the agent moved is kept in 3-hour buckets, and the cap applies to
    ///         the sum of the current bucket and the 8 before it (the last 24 to 27 hours). Any 24-hour stretch is
    ///         therefore inside the cap; there is no midnight at which the count starts again.
    uint64 public constant BUCKET = 3 hours;
    uint64 internal constant SLOTS = 9;
    /// @notice The most slippage an owner can allow: 20% (B:70, "Slippage <= 20%"). The default policy is 1% (B:122).
    uint16 public constant MAX_SLIPPAGE_BPS = 2000;
    uint64 public lastBucket;
    uint64[9] internal _spent; // ring: bucket b lives in slot b % SLOTS
    uint8 private _lock; // 0 = not initialised, 1 = idle, 2 = entered
    /// @notice The strategy's HyperCore account and the keeper registrar the owner named for it (D47). Stored only:
    ///         the vault never calls out with it and it never moves funds. A HyperCore adapter reads it later.
    address public hlAccount;
    address public hlRegistrar;
    /// @notice Where margin for each venue must land: the owner's own account there (B:71). Only the owner sets it;
    ///         bytes32(0) means the venue cannot be funded.
    mapping(address venue => bytes32 account) public venueAccount;

    error AlreadyInit();
    error NotOwner();
    error NotAgent();
    error AgentExpired();
    error NotAdapter();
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
    error BadBinding();
    error NotVenue();
    error NoVenueAccount();

    event PolicySet(address indexed agent, uint64 agentUntil, uint64 dayCapUsd6, uint64 maxTradeUsd6, uint16 slipBps);
    event AgentRevoked();
    event Swapped(address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut);
    event Withdrawn(address indexed token, address indexed to, uint256 amount);
    event EthWithdrawn(address indexed to, uint256 amount);
    event HyperCoreAccountBound(address indexed hlAccount, address indexed registrar);
    event VenueAccountSet(address indexed venue, bytes32 account);
    event VenueFunded(address indexed venue, address indexed token, uint256 amount, bytes32 account);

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

    /// @notice Kill the agent key now and clear the HyperCore binding. Funds stay put; the owner can withdraw
    ///         whenever. A direct call does not use up the owner's factory nonce, so a setPolicy or bind signature
    ///         handed out earlier stays valid until its deadline: to kill those too, revoke with revokeBySig or call
    ///         factory.invalidateNonce() (SECURITY.md, signed actions). A held withdraw signature stays valid on
    ///         purpose, so a relayed exit already on its way is never cancelled.
    function revoke() external onlyOwnerOrFactory {
        policy.agent = address(0);
        policy.agentUntil = 0;
        emit AgentRevoked();
        if (hlAccount != address(0)) _bind(address(0), address(0));
    }

    /// @notice Name the strategy's HyperCore account and the keeper registrar for it, change them, or clear both
    ///         with (0, 0). Both set or both zero. Store-only: no call out, no funds touched (D47).
    function bindHyperCoreAccount(address hlAccount_, address registrar) external onlyOwnerOrFactory {
        if ((hlAccount_ == address(0)) != (registrar == address(0))) revert BadBinding();
        _bind(hlAccount_, registrar);
    }

    /// @notice Where venue margin for `venue` must land (B:71): the owner's own account there. bytes32(0) disables it.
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

    /// @notice Native HYPE (Elysium's gas coin) that reached this address (sent before the vault was opened, or
    ///         forced in) goes out to where the owner says. The vault never uses HYPE and has no way to receive it
    ///         once opened; this only makes sure such HYPE is not stuck. Owner only, like `withdraw`: the agent has
    ///         no path to it. The name keeps the EVM's generic "Eth" so the selector stays the same.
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

        uint256 usdIn = registry.valueUsd6(tokenIn, amountIn); // reverts: unlisted, or the price source refuses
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

    /// @notice Deposit margin, or make a bridge deposit, through a listed venue gateway (B:67), only into
    ///         venueAccount[venue], which only the owner sets. Counts toward the per-trade and day caps.
    function fundVenue(address venue, address token, uint256 amount) external nonReentrant {
        _onlyLiveAgent();
        if (!registry.isVenue(venue)) revert NotVenue();
        bytes32 account = venueAccount[venue];
        if (account == bytes32(0)) revert NoVenueAccount();
        if (amount == 0) revert ZeroAmount();
        _spend(registry.valueUsd6(token, amount)); // reverts: unlisted, or the price source refuses

        uint256 before = IERC20(token).balanceOf(address(this));
        _approve(token, venue, amount);
        IVenueGateway(venue).deposit(token, amount, account);
        _approve(token, venue, 0);
        uint256 afterBal = IERC20(token).balanceOf(address(this));
        if (afterBal > before) revert OverReturn();
        // slither-disable-next-line reentrancy-balance (balance re-read under nonReentrant; approval reset to 0)
        if (before - afterBal > amount) revert OverPull();
        emit VenueFunded(venue, token, before - afterBal, account);
    }

    // ───────────────────────────── views ─────────────────────────────

    /// @notice The HyperCore binding: (account, registrar), both zero when unbound.
    function hyperCoreBinding() external view returns (address account, address registrar) {
        return (hlAccount, hlRegistrar);
    }

    function agentLive() public view returns (bool) {
        return policy.agent != address(0) && block.timestamp <= policy.agentUntil;
    }

    /// @notice USD the agent can still move now, under the rolling day cap.
    function headroomUsd6() external view returns (uint256) {
        (uint256 used,) = _windowUsed();
        return used >= policy.dayCapUsd6 ? 0 : policy.dayCapUsd6 - used;
    }

    /// @notice USD the agent moved inside the rolling window that the day cap counts.
    function dayUsedUsd6() external view returns (uint256 used) {
        (used,) = _windowUsed();
    }

    // ───────────────────────────── internals ─────────────────────────────

    function _onlyLiveAgent() internal view {
        if (msg.sender != policy.agent || policy.agent == address(0)) revert NotAgent();
        if (block.timestamp > policy.agentUntil) revert AgentExpired();
    }

    function _spend(uint256 usd6) internal {
        if (usd6 > policy.maxTradeUsd6) revert TradeTooLarge();
        (uint256 used, uint64 cur) = _windowUsed();
        if (used + usd6 > policy.dayCapUsd6) revert DayCapHit();
        // buckets skipped since the last action hold figures from an older turn of the ring: clear them
        uint64 last = lastBucket;
        if (cur != last) {
            uint64 from = cur - last >= SLOTS ? cur + 1 - SLOTS : last + 1;
            for (uint64 b = from; b <= cur; ++b) {
                // slither-disable-next-line weak-prng (ring index, not randomness)
                _spent[b % SLOTS] = 0;
            }
            lastBucket = cur;
        }
        // slither-disable-next-line weak-prng (ring index, not randomness)
        _spent[cur % SLOTS] += uint64(usd6); // usd6 <= maxTradeUsd6, a uint64
    }

    /// @dev Sum of the buckets still inside the window: (cur - SLOTS, cur], only those written (<= lastBucket).
    function _windowUsed() internal view returns (uint256 used, uint64 cur) {
        cur = uint64(block.timestamp / BUCKET);
        uint64 last = lastBucket;
        uint64 from = cur + 1 > SLOTS ? cur + 1 - SLOTS : 0;
        for (uint64 b = from; b <= last; ++b) {
            // slither-disable-next-line weak-prng (ring index, not randomness)
            used += _spent[b % SLOTS];
        }
    }

    function _bind(address hlAccount_, address registrar) internal {
        hlAccount = hlAccount_;
        hlRegistrar = registrar;
        emit HyperCoreAccountBound(hlAccount_, registrar);
    }

    function _setPolicy(Policy calldata p) internal {
        if (p.maxSlippageBps > MAX_SLIPPAGE_BPS || p.maxTradeUsd6 > p.dayCapUsd6) revert BadPolicy();
        policy = p;
        emit PolicySet(p.agent, p.agentUntil, p.dayCapUsd6, p.maxTradeUsd6, p.maxSlippageBps);
    }

    function _approve(address token, address spender, uint256 amount) internal {
        (bool ok, bytes memory ret) = token.call(abi.encodeWithSelector(0x095ea7b3, spender, amount));
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert ApproveFailed();
    }
}
