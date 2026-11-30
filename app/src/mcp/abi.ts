// The contract surface the MCP server reads and prepares calls for. Every custom error the vault, the factory, the
// registry and the receipt board can revert with is listed, so a revert is reported by the contract's own error name
// (test/mcp/abi.test.ts keeps this list equal to the forge artifacts).
const POLICY = {
  type: "tuple",
  components: [
    { name: "agent", type: "address" }, { name: "agentUntil", type: "uint64" }, { name: "dayCapUsd6", type: "uint64" },
    { name: "maxTradeUsd6", type: "uint64" }, { name: "maxSlippageBps", type: "uint16" },
  ],
} as const;

const err = (name: string) => ({ type: "error", name, inputs: [] }) as const;

export const VAULT_ERRORS = ["AlreadyInit", "NotOwner", "NotAgent", "AgentExpired", "NotAdapter", "TradeTooLarge", "DayCapHit",
  "Slippage", "OverPull", "SameToken", "Reentered", "ZeroAmount", "BadPolicy", "OverReturn", "ApproveFailed",
  "EthTransferFailed", "BadBinding", "NotVenue", "NoVenueAccount"] as const;
export const FACTORY_ERRORS = ["Expired", "BadSigner", "NotVault"] as const;
export const BOARD_ERRORS = ["Exists", "NotAdmin", "NotReporter", "BadEpoch", "BadDelay", "NotQueued", "TooEarly", "ZeroRoot", "Frozen"] as const;
/** Registry and library errors reachable from a vault swap or transfer. */
export const LIB_ERRORS = ["TransferFailed", "TransferFromFailed", "BadAsset", "BadDecimals", "NotListed", "BadPrice",
  "InvalidSignatureLength", "InvalidSignatureS", "InvalidSignatureV", "InvalidSigner", "NotPendingOwner", "ZeroAddress"] as const;

export const ERRORS_ABI = [...new Set([...VAULT_ERRORS, ...FACTORY_ERRORS, ...BOARD_ERRORS, ...LIB_ERRORS])].map(err);

export const FACTORY_ABI = [
  { type: "function", name: "open", stateMutability: "nonpayable", inputs: [{ name: "salt", type: "bytes32" }, { name: "p", ...POLICY }], outputs: [{ type: "address" }] },
  { type: "function", name: "vaultOf", stateMutability: "view", inputs: [{ name: "owner", type: "address" }, { name: "salt", type: "bytes32" }], outputs: [{ type: "address" }] },
  { type: "function", name: "ownerOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "address" }] },
  { type: "function", name: "registry", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "implementation", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
] as const;

export const VAULT_ABI = [
  { type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "factory", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "policy", stateMutability: "view", inputs: [],
    outputs: [{ name: "agent", type: "address" }, { name: "agentUntil", type: "uint64" }, { name: "dayCapUsd6", type: "uint64" }, { name: "maxTradeUsd6", type: "uint64" }, { name: "maxSlippageBps", type: "uint16" }] },
  { type: "function", name: "agentLive", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
  { type: "function", name: "headroomUsd6", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "dayUsedUsd6", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "hyperCoreBinding", stateMutability: "view", inputs: [], outputs: [{ name: "account", type: "address" }, { name: "registrar", type: "address" }] },
  { type: "function", name: "setPolicy", stateMutability: "nonpayable", inputs: [{ name: "p", ...POLICY }], outputs: [] },
  { type: "function", name: "revoke", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "withdraw", stateMutability: "nonpayable", inputs: [{ name: "token", type: "address" }, { name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
  { type: "function", name: "venueAccount", stateMutability: "view", inputs: [{ name: "venue", type: "address" }], outputs: [{ type: "bytes32" }] },
  { type: "function", name: "setVenueAccount", stateMutability: "nonpayable", inputs: [{ name: "venue", type: "address" }, { name: "account", type: "bytes32" }], outputs: [] },
  { type: "function", name: "fundVenue", stateMutability: "nonpayable", inputs: [{ name: "venue", type: "address" }, { name: "token", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
  { type: "function", name: "withdrawEth", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
] as const;

export const ERC20_ABI = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
] as const;

export const BOARD_ABI = [
  { type: "function", name: "books", stateMutability: "view", inputs: [{ type: "bytes32" }],
    outputs: [{ name: "admin", type: "address" }, { name: "reporter", type: "address" }, { name: "attestation", type: "bytes32" }, { name: "lastEpoch", type: "uint64" }, { name: "rotationDelay", type: "uint64" }] },
  { type: "function", name: "roots", stateMutability: "view", inputs: [{ type: "bytes32" }, { type: "uint64" }],
    outputs: [{ name: "root", type: "bytes32" }, { name: "dataHash", type: "bytes32" }, { name: "postedAt", type: "uint64" }, { name: "leaves", type: "uint32" }] },
  { type: "function", name: "frozen", stateMutability: "view", inputs: [{ type: "bytes32" }], outputs: [{ type: "bool" }] },
] as const;
