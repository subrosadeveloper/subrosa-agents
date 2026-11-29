// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Owned2Step} from "./utils/Owned2Step.sol";
import {IERC20} from "./interfaces/IERC20.sol";
import {SafeTransferLib} from "./libraries/SafeTransferLib.sol";

/// @title  SubscriptionRouter
/// @notice Flat subscription plans paid in USDC from a separate account. Every payment is split in the same call:
///         treasury 10%, holder-perks budget 5%, buy-and-burn 5% (each rounded down) and operations the rest, so
///         the router never holds a balance. The payer is identified only by an opaque `accountTag` (a commitment
///         the app derives); the router knows nothing of strategy accounts, vaults or venues.
/// @dev    Owner = brand Safe. The owner can change plans and payees for future payments only; there is no path for
///         it to move a payer's funds or alter a past payment. A new or changed plan and new payees wait out DELAY
///         in public (queue, then anyone applies) and dies if not applied within GRACE after that; taking a plan off
///         sale is instant. Prices and periods are bounded.
contract SubscriptionRouter is Owned2Step {
    using SafeTransferLib for address;

    struct Plan {
        uint96 priceUsd6; // per period, USDC units (6 decimals)
        uint32 periodSecs;
        bool active;
    }

    uint8 public constant MAX_PERIODS = 12;
    uint256 public constant TREASURY_BPS = 1_000;
    uint256 public constant PERKS_BPS = 500;
    uint256 public constant BURN_BPS = 500;
    /// @notice Every plan or payee change waits this long between queue and apply (same as the registry default).
    uint64 public constant DELAY = 2 days;
    /// @notice A queued change can be applied from its eta until eta + GRACE. After that it is dead and must be
    ///         queued again, so an old queued change can never be sprung long after the public stopped watching.
    uint64 public constant GRACE = 14 days;
    uint96 public constant MAX_PRICE_USD6 = 10_000e6; // per period
    uint32 public constant MIN_PERIOD = 1 days;
    uint32 public constant MAX_PERIOD = 366 days;

    struct PendingPlan {
        Plan plan;
        uint64 eta;
    }

    struct PendingPayees {
        address ops;
        address treasury;
        address perks;
        address burn;
        uint64 eta;
    }

    IERC20 public immutable usdc;
    address public ops;
    address public treasury;
    address public perks;
    address public burn;

    mapping(uint8 => Plan) public plans;
    mapping(bytes32 => uint64) internal _paidUntil;
    mapping(uint8 => PendingPlan) public pendingPlan;
    PendingPayees public pendingPayees;

    error BadPlan();
    error BadPeriods();
    error ZeroPayee();
    error NotQueued();
    error TooEarly();
    error OverMax();
    error Expired();

    event PlanSet(uint8 indexed id, uint96 priceUsd6, uint32 periodSecs, bool active);
    event PayeesSet(address ops, address treasury, address perks, address burn);
    event PlanQueued(uint8 indexed id, uint96 priceUsd6, uint32 periodSecs, uint64 eta);
    event PlanCancelled(uint8 indexed id);
    event PayeesQueued(address ops, address treasury, address perks, address burn, uint64 eta);
    event PayeesCancelled();
    event Rescued(address indexed token, address indexed to, uint256 amount);
    event Paid(bytes32 indexed accountTag, uint8 planId, uint8 periods, uint64 paidUntil, uint256 amount);

    constructor(address owner_, IERC20 usdc_, address ops_, address treasury_, address perks_, address burn_)
        Owned2Step(owner_)
    {
        if (address(usdc_) == address(0)) revert ZeroPayee();
        usdc = usdc_;
        _setPayees(ops_, treasury_, perks_, burn_);
    }

    // ───────────────────────────── owner ─────────────────────────────

    /// @notice Queue a live plan (new, repriced or retimed). It applies after DELAY; paid time is never touched.
    function queuePlan(uint8 id, Plan calldata p) external onlyOwner {
        if (!p.active || p.priceUsd6 == 0 || p.priceUsd6 > MAX_PRICE_USD6) revert BadPlan();
        if (p.periodSecs < MIN_PERIOD || p.periodSecs > MAX_PERIOD) revert BadPlan();
        uint64 eta = uint64(block.timestamp) + DELAY;
        pendingPlan[id] = PendingPlan(p, eta);
        emit PlanQueued(id, p.priceUsd6, p.periodSecs, eta);
    }

    /// @notice Anyone applies a queued plan once its delay has passed and before eta + GRACE.
    function applyPlan(uint8 id) external {
        PendingPlan memory q = pendingPlan[id];
        _due(q.eta);
        plans[id] = q.plan;
        delete pendingPlan[id];
        emit PlanSet(id, q.plan.priceUsd6, q.plan.periodSecs, true);
    }

    function cancelQueuedPlan(uint8 id) external onlyOwner {
        if (pendingPlan[id].eta == 0) revert NotQueued();
        delete pendingPlan[id];
        emit PlanCancelled(id);
    }

    /// @notice Taking a plan off sale is instant (it removes power) and drops any queued change to it.
    function deactivatePlan(uint8 id) external onlyOwner {
        plans[id].active = false;
        delete pendingPlan[id];
        Plan memory p = plans[id];
        emit PlanSet(id, p.priceUsd6, p.periodSecs, false);
    }

    /// @notice Queue new payees for future payments; they apply after DELAY.
    function queuePayees(address ops_, address treasury_, address perks_, address burn_) external onlyOwner {
        _checkPayees(ops_, treasury_, perks_, burn_);
        uint64 eta = uint64(block.timestamp) + DELAY;
        pendingPayees = PendingPayees(ops_, treasury_, perks_, burn_, eta);
        emit PayeesQueued(ops_, treasury_, perks_, burn_, eta);
    }

    /// @notice Anyone applies the queued payees once their delay has passed and before eta + GRACE.
    function applyPayees() external {
        PendingPayees memory q = pendingPayees;
        _due(q.eta);
        delete pendingPayees;
        _setPayees(q.ops, q.treasury, q.perks, q.burn);
    }

    function cancelQueuedPayees() external onlyOwner {
        if (pendingPayees.eta == 0) revert NotQueued();
        delete pendingPayees;
        emit PayeesCancelled();
    }

    /// @notice Send tokens that reached this contract by mistake (a donation, a direct transfer) to `to`. Every
    ///         payment is split out in the call that takes it, so nothing a payer paid ever rests here: whatever
    ///         balance exists between calls is stray, and this is the only way out for it.
    function rescue(address token, address to) external onlyOwner returns (uint256 amount) {
        if (to == address(0)) revert ZeroPayee();
        amount = IERC20(token).balanceOf(address(this));
        token.safeTransfer(to, amount);
        emit Rescued(token, to, amount);
    }

    // ───────────────────────────── pay ─────────────────────────────

    /// @notice msg.sender pays for `periods` periods of `planId` on `accountTag`. Needs a USDC allowance.
    ///         `maxAmount` is the most the payer agrees to pay: if a queued price change lands between the quote
    ///         and this call and the total is higher, the call reverts instead of charging more.
    /// @dev    `accountTag` is published next to the payer wallet in `Paid`. It must be a subscription-only
    ///         commitment: never reuse the tag a statement leaf carries on the ReceiptBoard.
    function pay(bytes32 accountTag, uint8 planId, uint8 periods, uint256 maxAmount) external {
        (uint256 amount, uint64 until) = _quote(accountTag, planId, periods);
        if (amount > maxAmount) revert OverMax();
        _paidUntil[accountTag] = until;
        _split(msg.sender, amount);
        emit Paid(accountTag, planId, periods, until, amount);
    }

    // ───────────────────────────── views ─────────────────────────────

    function paidUntil(bytes32 accountTag) external view returns (uint64) {
        return _paidUntil[accountTag];
    }

    /// @notice How `amount` is split: ops gets the remainder so the parts always sum to `amount`.
    function splitOf(uint256 amount) public pure returns (uint256 o, uint256 t, uint256 p, uint256 b) {
        t = (amount * TREASURY_BPS) / 10_000;
        p = (amount * PERKS_BPS) / 10_000;
        b = (amount * BURN_BPS) / 10_000;
        o = amount - t - p - b;
    }

    // ───────────────────────────── internals ─────────────────────────────

    function _quote(bytes32 accountTag, uint8 planId, uint8 periods)
        internal
        view
        returns (uint256 amount, uint64 until)
    {
        Plan memory p = plans[planId];
        if (!p.active) revert BadPlan();
        if (periods == 0 || periods > MAX_PERIODS) revert BadPeriods();
        amount = uint256(p.priceUsd6) * periods;
        uint64 start = _paidUntil[accountTag];
        if (start < block.timestamp) start = uint64(block.timestamp);
        until = start + uint64(p.periodSecs) * periods;
    }

    function _split(address from, uint256 amount) internal {
        (uint256 o, uint256 t, uint256 p, uint256 b) = splitOf(amount);
        _move(from, ops, o);
        _move(from, treasury, t);
        _move(from, perks, p);
        _move(from, burn, b);
    }

    function _move(address from, address to, uint256 amount) internal {
        if (amount == 0) return;
        address(usdc).safeTransferFrom(from, to, amount);
    }

    function _due(uint64 eta) internal view {
        if (eta == 0) revert NotQueued();
        if (block.timestamp < eta) revert TooEarly();
        if (block.timestamp > eta + GRACE) revert Expired();
    }

    function _checkPayees(address ops_, address treasury_, address perks_, address burn_) internal pure {
        if (ops_ == address(0) || treasury_ == address(0) || perks_ == address(0) || burn_ == address(0)) {
            revert ZeroPayee();
        }
    }

    function _setPayees(address ops_, address treasury_, address perks_, address burn_) internal {
        _checkPayees(ops_, treasury_, perks_, burn_);
        (ops, treasury, perks, burn) = (ops_, treasury_, perks_, burn_);
        emit PayeesSet(ops_, treasury_, perks_, burn_);
    }
}
