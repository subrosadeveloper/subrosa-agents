// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Owned2Step} from "./utils/Owned2Step.sol";
import {Asset} from "./libraries/AgentTypes.sol";
import {IPriceSource} from "./interfaces/IPriceSource.sol";

/// @title  AgentRegistry
/// @notice The curated list every vault reads: which assets can be traded and how they are priced and which swap
///         adapters and venue gateways an agent may route through. Owner = brand Safe.
///         Rule: adding power waits out a timelock; removing power is instant. A compromised owner can stop
///         trading at once but cannot slip in a new adapter or price source without a public delay, and nothing
///         here can touch vault balances or block an owner's withdrawal.
contract AgentRegistry is Owned2Step {
    uint64 public constant MIN_DELAY = 1 days;
    uint64 public constant MAX_DELAY = 30 days;
    /// @notice A queued change can be applied from its eta until eta + GRACE. After that it is dead and must be
    ///         queued again, so an old queued change can never be sprung long after the public stopped watching.
    uint64 public constant GRACE = 14 days;

    uint64 public delay;
    mapping(address => Asset) internal _assets;
    mapping(address => bool) public isAdapter;

    struct PendingAsset {
        Asset cfg;
        uint64 eta;
    }

    mapping(address => PendingAsset) public pendingAsset;
    mapping(address => uint64) public pendingAdapter; // eta
    uint64 public pendingDelay;
    uint64 public pendingDelayEta;
    mapping(address => bool) public isVenue;
    mapping(address => uint64) public pendingVenue; // eta

    error BadDelay();
    error NotQueued();
    error TooEarly();
    error BadAsset();
    error BadDecimals();
    error NotListed();
    error BadPrice();
    error Expired();

    event AssetQueued(address indexed token, uint64 eta);
    event AssetSet(address indexed token);
    event AssetDelisted(address indexed token);
    event AdapterQueued(address indexed adapter, uint64 eta);
    event AdapterSet(address indexed adapter, bool on);
    event DelayQueued(uint64 delay, uint64 eta);
    event DelaySet(uint64 delay);
    event DelayCancelled(uint64 delay);
    event AssetQueueCancelled(address indexed token);
    event AdapterQueueCancelled(address indexed adapter);
    event VenueQueued(address indexed venue, uint64 eta);
    event VenueSet(address indexed venue, bool on);
    event VenueQueueCancelled(address indexed venue);

    constructor(address safe, uint64 delay_) Owned2Step(safe) {
        if (delay_ < MIN_DELAY || delay_ > MAX_DELAY) revert BadDelay();
        delay = delay_;
    }

    // ───────────────────────────── adding power: queue, wait, apply ─────────────────────────────

    function queueAsset(address token, Asset calldata cfg) external onlyOwner {
        if (token == address(0) || !cfg.listed || cfg.decimals > 36) revert BadAsset();
        // Exactly one way to price: a fixed 1 USD asset names no source, any other asset must name one.
        if (cfg.fixedUsd == (cfg.source != address(0))) revert BadAsset();
        // The listed decimals must be the token's own: a wrong figure would misvalue every cap by powers of ten.
        (bool ok, bytes memory ret) = token.staticcall(abi.encodeWithSignature("decimals()"));
        if (!ok || ret.length != 32 || abi.decode(ret, (uint256)) != cfg.decimals) revert BadDecimals();
        uint64 eta = uint64(block.timestamp) + delay;
        pendingAsset[token] = PendingAsset(cfg, eta);
        emit AssetQueued(token, eta);
    }

    function applyAsset(address token) external {
        PendingAsset memory p = pendingAsset[token];
        _due(p.eta);
        _assets[token] = p.cfg;
        delete pendingAsset[token];
        emit AssetSet(token);
    }

    function queueAdapter(address adapter) external onlyOwner {
        if (adapter == address(0)) revert BadAsset();
        uint64 eta = uint64(block.timestamp) + delay;
        pendingAdapter[adapter] = eta;
        emit AdapterQueued(adapter, eta);
    }

    function applyAdapter(address adapter) external {
        uint64 eta = pendingAdapter[adapter];
        _due(eta);
        isAdapter[adapter] = true;
        delete pendingAdapter[adapter];
        emit AdapterSet(adapter, true);
    }

    /// @notice List a venue gateway (B:86): a contract that deposits margin into the account the vault owner set.
    function queueVenue(address venue) external onlyOwner {
        if (venue == address(0)) revert BadAsset();
        uint64 eta = uint64(block.timestamp) + delay;
        pendingVenue[venue] = eta;
        emit VenueQueued(venue, eta);
    }

    function applyVenue(address venue) external {
        uint64 eta = pendingVenue[venue];
        _due(eta);
        isVenue[venue] = true;
        delete pendingVenue[venue];
        emit VenueSet(venue, true);
    }

    /// @notice Changing the delay itself waits out the current delay, in both directions.
    function queueDelay(uint64 d) external onlyOwner {
        if (d < MIN_DELAY || d > MAX_DELAY) revert BadDelay();
        pendingDelay = d;
        pendingDelayEta = uint64(block.timestamp) + delay;
        emit DelayQueued(d, pendingDelayEta);
    }

    function applyDelay() external {
        _due(pendingDelayEta);
        delay = pendingDelay;
        pendingDelay = 0;
        pendingDelayEta = 0;
        emit DelaySet(delay);
    }

    // ───────────────────────────── removing power: instant ─────────────────────────────

    function delistAsset(address token) external onlyOwner {
        delete _assets[token];
        delete pendingAsset[token];
        emit AssetDelisted(token);
    }

    function removeAdapter(address adapter) external onlyOwner {
        isAdapter[adapter] = false;
        delete pendingAdapter[adapter];
        emit AdapterSet(adapter, false);
    }

    /// @notice Instant (B:87): the gateway stops at once and any queued re-listing of it is dropped.
    function removeVenue(address venue) external onlyOwner {
        isVenue[venue] = false;
        delete pendingVenue[venue];
        emit VenueSet(venue, false);
    }

    /// @notice Drop a queued listing or re-config and leave the live asset exactly as it is.
    function cancelQueuedAsset(address token) external onlyOwner {
        if (pendingAsset[token].eta == 0) revert NotQueued();
        delete pendingAsset[token];
        emit AssetQueueCancelled(token);
    }

    function cancelQueuedAdapter(address adapter) external onlyOwner {
        if (pendingAdapter[adapter] == 0) revert NotQueued();
        delete pendingAdapter[adapter];
        emit AdapterQueueCancelled(adapter);
    }

    function cancelQueuedVenue(address venue) external onlyOwner {
        if (pendingVenue[venue] == 0) revert NotQueued();
        delete pendingVenue[venue];
        emit VenueQueueCancelled(venue);
    }

    function cancelQueuedDelay() external onlyOwner {
        emit DelayCancelled(pendingDelay);
        pendingDelay = 0;
        pendingDelayEta = 0;
    }

    function _due(uint64 eta) internal view {
        if (eta == 0) revert NotQueued();
        if (block.timestamp < eta) revert TooEarly();
        if (block.timestamp > eta + GRACE) revert Expired();
    }

    // ───────────────────────────── pricing ─────────────────────────────

    function asset(address token) external view returns (Asset memory) {
        return _assets[token];
    }

    /// @notice USD price of one whole token, 18 decimals. Reverts if unlisted, or if the asset's price source
    ///         reverts (stale, not positive) or answers zero.
    function priceUsd18(address token) public view returns (uint256) {
        Asset memory a = _assets[token];
        if (!a.listed) revert NotListed();
        if (a.fixedUsd) return 1e18;
        uint256 px = IPriceSource(a.source).priceUsd18(token);
        if (px == 0) revert BadPrice();
        return px;
    }

    /// @notice USD value (6 decimals) of a raw token amount, rounded up: any non-zero amount is worth at least one
    ///         unit, so dust is never valued at nothing against a cap or a price floor.
    function valueUsd6(address token, uint256 amount) public view returns (uint256) {
        uint256 px = priceUsd18(token);
        uint256 denom = (10 ** _assets[token].decimals) * 1e12;
        uint256 n = amount * px;
        return n == 0 ? 0 : (n - 1) / denom + 1;
    }

    /// @notice Raw token amount worth `usd6`, rounded down.
    function amountForUsd6(address token, uint256 usd6) public view returns (uint256) {
        uint256 px = priceUsd18(token);
        return (usd6 * 1e12 * (10 ** _assets[token].decimals)) / px;
    }
}
