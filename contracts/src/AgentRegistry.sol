// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Owned2Step} from "./utils/Owned2Step.sol";
import {Asset} from "./libraries/AgentTypes.sol";
import {AggregatorV3Interface} from "./interfaces/AggregatorV3Interface.sol";
import {IERC8056} from "./interfaces/IERC8056.sol";

/// @title  AgentRegistry
/// @notice The curated list every vault reads: which assets can be traded and how they are priced, which swap
///         adapters and venue gateways an agent may route through. Owner = brand Safe.
///         Rule: adding power waits out a timelock; removing power is instant. A compromised owner can stop
///         trading at once but cannot slip in a new adapter or price feed without a public delay, and nothing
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
    mapping(address => bool) public isVenue;

    struct PendingAsset {
        Asset cfg;
        uint64 eta;
    }

    mapping(address => PendingAsset) public pendingAsset;
    mapping(address => uint64) public pendingAdapter; // eta
    mapping(address => uint64) public pendingVenue; //   eta
    uint64 public pendingDelay;
    uint64 public pendingDelayEta;

    error BadDelay();
    error NotQueued();
    error TooEarly();
    error BadAsset();
    error NotListed();
    error Stale();
    error BadPrice();
    error CorporateAction();
    error Expired();

    event AssetQueued(address indexed token, uint64 eta);
    event AssetSet(address indexed token);
    event AssetDelisted(address indexed token);
    event AdapterQueued(address indexed adapter, uint64 eta);
    event AdapterSet(address indexed adapter, bool on);
    event VenueQueued(address indexed venue, uint64 eta);
    event VenueSet(address indexed venue, bool on);
    event DelayQueued(uint64 delay, uint64 eta);
    event DelaySet(uint64 delay);
    event DelayCancelled(uint64 delay);
    event AssetQueueCancelled(address indexed token);
    event AdapterQueueCancelled(address indexed adapter);
    event VenueQueueCancelled(address indexed venue);

    constructor(address safe, uint64 delay_) Owned2Step(safe) {
        if (delay_ < MIN_DELAY || delay_ > MAX_DELAY) revert BadDelay();
        delay = delay_;
    }

    // ───────────────────────────── adding power: queue, wait, apply ─────────────────────────────

    function queueAsset(address token, Asset calldata cfg) external onlyOwner {
        if (token == address(0) || !cfg.listed || cfg.decimals > 36) revert BadAsset();
        if (!cfg.fixedUsd && (cfg.feed == address(0) || cfg.maxStale == 0)) revert BadAsset();
        if (cfg.isStock && cfg.actionGuard == 0) revert BadAsset(); // a split must never price straight through
        // Contradictory settings are refused instead of silently ignored: a fixed 1 USD asset has no feed, no
        // staleness bound and is never a stock (fixedUsd would skip the corporate-action guard); the multiplier
        // and guard fields mean something only for a stock.
        if (cfg.fixedUsd && (cfg.isStock || cfg.feed != address(0) || cfg.maxStale != 0)) revert BadAsset();
        if (!cfg.isStock && (cfg.multiplierEmbedded || cfg.actionGuard != 0)) revert BadAsset();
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

    /// @notice USD price of one whole token, 18 decimals. Reverts if unlisted, stale, non-positive, or inside a
    ///         corporate-action guard window (scheduled ERC-8056 multiplier change).
    function priceUsd18(address token) public view returns (uint256) {
        Asset memory a = _assets[token];
        if (!a.listed) revert NotListed();
        if (a.fixedUsd) return 1e18;
        (, int256 answer,, uint256 updatedAt,) = AggregatorV3Interface(a.feed).latestRoundData();
        if (answer <= 0) revert BadPrice();
        if (updatedAt > block.timestamp || block.timestamp - updatedAt > a.maxStale) revert Stale();
        uint8 fd = AggregatorV3Interface(a.feed).decimals();
        uint256 px = uint256(answer) * 10 ** (18 - fd);
        if (a.isStock) {
            IERC8056 st = IERC8056(token);
            uint256 at = st.effectiveAt();
            if (at != 0) {
                // On the timestamp window alone: the real token reports uiMultiplier == newUIMultiplier once `at`
                // has passed, so comparing the two would skip the whole post-change half of the window.
                if (block.timestamp + a.actionGuard >= at && block.timestamp <= at + a.actionGuard) {
                    revert CorporateAction();
                }
                // After the change, a round published before it still carries the old multiplier.
                if (block.timestamp >= at && updatedAt < at) revert CorporateAction();
            }
            if (!a.multiplierEmbedded) px = (px * st.uiMultiplier()) / 1e18;
        }
        return px;
    }

    /// @notice USD value (6 decimals) of a raw token amount, rounded down.
    function valueUsd6(address token, uint256 amount) public view returns (uint256) {
        uint256 px = priceUsd18(token);
        return (amount * px) / (10 ** _assets[token].decimals) / 1e12;
    }

    /// @notice Raw token amount worth `usd6`, rounded down.
    function amountForUsd6(address token, uint256 usd6) public view returns (uint256) {
        uint256 px = priceUsd18(token);
        return (usd6 * 1e12 * (10 ** _assets[token].decimals)) / px;
    }
}
