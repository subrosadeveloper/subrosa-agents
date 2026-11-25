// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice What the agent key may do with one vault. Set by the vault owner only. All USD figures use 6 decimals.
/// @dev    The agent proposes, this policy disposes: every limit is checked on-chain against the registry's
///         oracle values, never against numbers the agent supplies.
struct Policy {
    address agent; //          attested TEE key (or any key the owner chooses); zero = no agent
    uint64 agentUntil; //      unix seconds; the key is dead after this, whatever else happens
    uint64 dayCapUsd6; //      max USD the agent may move in any 24 hours (swaps + venue funding)
    uint64 maxTradeUsd6; //    max USD per single action
    uint16 maxSlippageBps; //  floor on what comes back, measured against the oracle, not the agent's quote
}

/// @notice One listed asset. Stock Tokens follow ERC-8056 (non-rebasing balance x uiMultiplier).
struct Asset {
    bool listed;
    bool fixedUsd; //            1 token = 1 USD (USDG); feed ignored
    bool isStock; //             ERC-8056 Stock Token
    bool multiplierEmbedded; //  feed answer already includes uiMultiplier (RHC Chainlink equity feeds do)
    uint8 decimals;
    uint32 maxStale; //          seconds; equity feeds are 24/5, so weekends go stale and on-chain swaps stop
    uint32 actionGuard; //       seconds either side of a scheduled multiplier change when trading is blocked
    address feed; //             Chainlink-style aggregator, USD quote
}

/// @notice Swap adapter: pulls up to `amountIn` of `tokenIn` from msg.sender (the vault), sends at least
///         `minOut` of `tokenOut` to `to`. The vault re-measures both sides; the return value is informational.
interface IAgentAdapter {
    function swap(address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut, address to, bytes calldata data)
        external
        returns (uint256 amountOut);
}

/// @notice Venue gateway: deposits margin into a venue account the vault owner chose. The vault passes the
///         owner-set account; the agent can never pick the destination.
interface IVenueGateway {
    function deposit(address token, uint256 amount, bytes32 account) external;
}
