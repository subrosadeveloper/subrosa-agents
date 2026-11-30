// The five owner actions the relayer may submit, their argument shapes, and the ONLY place calldata is built.
// The relayer never edits a field: encodeCall takes the received fields verbatim, and the factory checks the owner's
// signature over exactly those fields, so any change makes the call revert.
import { z } from "zod";
import { concat, encodeFunctionData, keccak256, numberToHex, recoverTypedDataAddress, type Address, type Hex } from "viem";
import { bindHyperCoreTypedData, openTypedData, revokeTypedData, setVenueAccountTypedData, withdrawTypedData } from "../../../sdk/src/vault";

/** bind: the owner names the vault's HyperCore account and its registrar (D47, store-only).
 *  venueAccount: the owner names where margin for a listed venue lands (B:71, relayed as setVenueAccountBySig, B:80). */
export type Kind = "open" | "withdraw" | "revoke" | "bind" | "venueAccount";
export const KINDS: Kind[] = ["open", "withdraw", "revoke", "bind", "venueAccount"];
/** Exits: their own lane, ahead of everything, never gated. */
export const EXIT_KINDS: ReadonlySet<Kind> = new Set<Kind>(["withdraw", "revoke"]);
export const isExit = (k: Kind) => EXIT_KINDS.has(k);

const POLICY_T = {
  type: "tuple",
  components: [
    { name: "agent", type: "address" }, { name: "agentUntil", type: "uint64" }, { name: "dayCapUsd6", type: "uint64" },
    { name: "maxTradeUsd6", type: "uint64" }, { name: "maxSlippageBps", type: "uint16" },
  ],
} as const;

export const FACTORY_ABI = [
  { type: "function", name: "openBySig", stateMutability: "nonpayable", outputs: [{ type: "address" }],
    inputs: [{ name: "owner", type: "address" }, { name: "salt", type: "bytes32" }, { name: "p", ...POLICY_T }, { name: "deadline", type: "uint256" }, { name: "sig", type: "bytes" }] },
  { type: "function", name: "withdrawBySig", stateMutability: "nonpayable", outputs: [],
    inputs: [{ name: "vault", type: "address" }, { name: "token", type: "address" }, { name: "to", type: "address" }, { name: "amount", type: "uint256" }, { name: "deadline", type: "uint256" }, { name: "sig", type: "bytes" }] },
  { type: "function", name: "revokeBySig", stateMutability: "nonpayable", outputs: [],
    inputs: [{ name: "vault", type: "address" }, { name: "deadline", type: "uint256" }, { name: "sig", type: "bytes" }] },
  { type: "function", name: "bindHyperCoreAccountBySig", stateMutability: "nonpayable", outputs: [],
    inputs: [{ name: "vault", type: "address" }, { name: "hlAccount", type: "address" }, { name: "registrar", type: "address" }, { name: "deadline", type: "uint256" }, { name: "sig", type: "bytes" }] },
  { type: "function", name: "setVenueAccountBySig", stateMutability: "nonpayable", outputs: [],
    inputs: [{ name: "vault", type: "address" }, { name: "venue", type: "address" }, { name: "account", type: "bytes32" }, { name: "deadline", type: "uint256" }, { name: "sig", type: "bytes" }] },
  { type: "function", name: "nonces", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "ownerOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "address" }] },
  { type: "function", name: "registry", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "error", name: "Expired", inputs: [] },
  { type: "error", name: "BadSigner", inputs: [] },
  { type: "error", name: "NotVault", inputs: [] },
] as const;

const addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform((s) => s as Address);
const b32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/).transform((s) => s as Hex);
const uint = (bits: number) =>
  z.union([z.string().regex(/^\d{1,78}$/), z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), z.bigint().nonnegative()])
    .transform((v) => BigInt(v))
    .refine((v) => v < 1n << BigInt(bits), `exceeds uint${bits}`);

export const ARG_SCHEMAS = {
  open: z.strictObject({
    owner: addr, salt: b32, deadline: uint(256),
    policy: z.strictObject({ agent: addr, agentUntil: uint(64), dayCapUsd6: uint(64), maxTradeUsd6: uint(64), maxSlippageBps: uint(16).transform(Number) }),
  }),
  withdraw: z.strictObject({ vault: addr, token: addr, to: addr, amount: uint(256), deadline: uint(256) }),
  revoke: z.strictObject({ vault: addr, deadline: uint(256) }),
  bind: z.strictObject({ vault: addr, hlAccount: addr, registrar: addr, deadline: uint(256) }),
  venueAccount: z.strictObject({ vault: addr, venue: addr, account: b32, deadline: uint(256) }),
} as const;

export type Args = {
  open: z.output<typeof ARG_SCHEMAS.open>;
  withdraw: z.output<typeof ARG_SCHEMAS.withdraw>;
  revoke: z.output<typeof ARG_SCHEMAS.revoke>;
  bind: z.output<typeof ARG_SCHEMAS.bind>;
  venueAccount: z.output<typeof ARG_SCHEMAS.venueAccount>;
};
export type AnyArgs = Args[Kind];

export const RelayBody = z.strictObject({
  kind: z.enum(["open", "withdraw", "revoke", "bind", "venueAccount"]),
  args: z.unknown(),
  // Exactly 65 bytes: the factory accepts nothing else (ECDSA.sol), and an unbounded string costs CPU (r1-relayer-03).
  sig: z.string().max(132).regex(/^0x[0-9a-fA-F]{130}$/).transform((s) => s as Hex),
});

export interface Parsed { kind: Kind; args: AnyArgs; sig: Hex }
export function parseRequest(body: unknown): { ok: true; value: Parsed } | { ok: false; detail: string } {
  const b = RelayBody.safeParse(body);
  if (!b.success) return { ok: false, detail: b.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
  const a = ARG_SCHEMAS[b.data.kind].safeParse(b.data.args);
  if (!a.success) return { ok: false, detail: a.error.issues.map((i) => `args.${i.path.join(".")}: ${i.message}`).join("; ") };
  return { ok: true, value: { kind: b.data.kind, args: a.data as AnyArgs, sig: b.data.sig } };
}

/** Pure. The only place calldata is built: the received fields, in the factory's order, plus the signature. */
export function encodeCall(kind: Kind, args: AnyArgs, sig: Hex): Hex {
  switch (kind) {
    case "open": {
      const a = args as Args["open"];
      return encodeFunctionData({ abi: FACTORY_ABI, functionName: "openBySig", args: [a.owner, a.salt, a.policy, a.deadline, sig] });
    }
    case "withdraw": {
      const a = args as Args["withdraw"];
      return encodeFunctionData({ abi: FACTORY_ABI, functionName: "withdrawBySig", args: [a.vault, a.token, a.to, a.amount, a.deadline, sig] });
    }
    case "revoke": {
      const a = args as Args["revoke"];
      return encodeFunctionData({ abi: FACTORY_ABI, functionName: "revokeBySig", args: [a.vault, a.deadline, sig] });
    }
    case "bind": {
      const a = args as Args["bind"];
      return encodeFunctionData({ abi: FACTORY_ABI, functionName: "bindHyperCoreAccountBySig", args: [a.vault, a.hlAccount, a.registrar, a.deadline, sig] });
    }
    case "venueAccount": {
      const a = args as Args["venueAccount"];
      return encodeFunctionData({ abi: FACTORY_ABI, functionName: "setVenueAccountBySig", args: [a.vault, a.venue, a.account, a.deadline, sig] });
    }
  }
}

/** The owner's typed data for this action (sdk vault.ts builders), at the owner's factory nonce. */
export function typedDataFor(kind: Kind, args: AnyArgs, chainId: number, factory: Address, nonce: bigint) {
  switch (kind) {
    case "open": { const a = args as Args["open"]; return openTypedData(factory, chainId, a.owner, a.salt, a.policy, nonce, a.deadline); }
    case "withdraw": { const a = args as Args["withdraw"]; return withdrawTypedData(factory, chainId, a.vault, a.token, a.to, a.amount, nonce, a.deadline); }
    case "revoke": { const a = args as Args["revoke"]; return revokeTypedData(factory, chainId, a.vault, nonce, a.deadline); }
    case "bind": { const a = args as Args["bind"]; return bindHyperCoreTypedData(factory, chainId, a.vault, a.hlAccount, a.registrar, nonce, a.deadline); }
    case "venueAccount": { const a = args as Args["venueAccount"]; return setVenueAccountTypedData(factory, chainId, a.vault, a.venue, a.account, nonce, a.deadline); }
  }
}

/** Address that signed these exact fields at `nonce`; any edited field recovers a different address. */
export async function recoverSigner(kind: Kind, args: AnyArgs, sig: Hex, chainId: number, factory: Address, nonce: bigint): Promise<Address> {
  return recoverTypedDataAddress({ ...(typedDataFor(kind, args, chainId, factory, nonce) as any), signature: sig });
}

/** Deterministic request id: the same signed request always maps to the same id (idempotent). */
export function requestId(chainId: number, factory: Address, data: Hex): Hex {
  return keccak256(concat([numberToHex(chainId, { size: 32 }), factory, data]));
}
