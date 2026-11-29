// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice What the agent key may do with one vault. Set by the vault owner only. All USD figures use 6 decimals.
/// @dev    The agent proposes, this policy disposes: every limit is checked on-chain against the registry's
///         oracle values, never against numbers the agent supplies.
struct Policy {
    address agent; //          attested TEE key (or any key the owner chooses); zero = no agent
    uint64 agentUntil; //      unix seconds; the key is dead after this, whatever else happens
    uint64 dayCapUsd6; //      max USD the agent may move in any 24 hours (swaps)
    uint64 maxTradeUsd6; //    max USD per single action
    uint16 maxSlippageBps; //  floor on what comes back, measured against the oracle, not the agent's quote
}

/// @notice One listed asset. Either it is worth exactly 1 USD per token (USDC) or a price source prices it.
struct Asset {
    bool listed;
    bool fixedUsd; //  1 token = 1 USD (USDC); no source
    uint8 decimals;
    address source; // IPriceSource that prices this token (staleness and sign checked there); zero when fixedUsd
}

/// @notice Swap adapter: pulls up to `amountIn` of `tokenIn` from msg.sender (the vault), sends at least
///         `minOut` of `tokenOut` to `to`. The vault re-measures both sides; the return value is informational.
interface IAgentAdapter {
    function swap(address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut, address to, bytes calldata data)
        external
        returns (uint256 amountOut);
}

/// @notice Venue gateway (B:67, B:277): deposits margin, or makes a bridge deposit, into the venue account the vault
///         owner set. It must credit `account` and nothing else; the vault passes the owner-set account, so the agent
///         can never pick the destination, and re-measures what the gateway pulled.
interface IVenueGateway {
    function deposit(address token, uint256 amount, bytes32 account) external;
}
