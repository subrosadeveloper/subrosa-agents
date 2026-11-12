// HL and Arcus agent approvals (R3). The enclave issues the key; the master signs the approval; the page refuses an
// agent address it saw before, an HL expiry beyond 30 days, and any Arcus index outside 0-9 (255 means every sub-account).
import { enclaveCall } from "./auth";
import { masterSigner, withRoot, type Master } from "./session";
import { reviveTypedData, type TypedData } from "./typed";
import { concat, keccak256, stringToHex, type Address, type Hex } from "viem";

export const HL_DAYS = 30;
export const ARCUS_DAYS = 30;
const DAY = 86_400_000;
const SEEN_KEY = "subrosa.agents.seen.v2"; // salted hashes only: keccak256(salt || address); the salt comes from the in-memory root
const OLD_KEY = "subrosa.agents.seen"; // earlier builds kept plain addresses; removed on first use

const seen = new Set<string>();
const saltOf = (): Hex => withRoot((root) => keccak256(concat([root, stringToHex("subrosa.agents.seen.salt")])));
const tag = (address: string): string => keccak256(concat([saltOf(), address.toLowerCase() as Hex]));
function loadSeen() {
  try { globalThis.localStorage?.removeItem(OLD_KEY); } catch { /* storage blocked */ }
  try { for (const h of JSON.parse(globalThis.localStorage?.getItem(SEEN_KEY) ?? "[]") as string[]) seen.add(h); } catch { /* none */ }
}
function remember(a: string) {
  seen.add(tag(a));
  try { globalThis.localStorage?.setItem(SEEN_KEY, JSON.stringify([...seen])); } catch { /* storage blocked */ }
}
export const _resetSeenForTests = () => seen.clear();

/** Kept in memory for this page load only, so the Telegram link can offer it. Not written anywhere. */
let lastAgent: string | null = null;
export const lastAgentAddress = (): string | null => lastAgent;

export async function approveHl(m: Master, now: () => number = Date.now): Promise<void> {
  loadSeen();
  const r = await enclaveCall<{ agentAddress: Address; typedData: TypedData }>(m, "POST", `/v1/masters/${m.address.toLowerCase()}/agents`, { venue: "hl-tradexyz" });
  if (seen.has(tag(r.agentAddress))) throw new Error("the service offered an agent key address that was used before; refusing");
  const td = reviveTypedData(r.typedData);
  const until = /valid_until (\d+)/.exec(String(td.message.agentName ?? ""))?.[1];
  const t = now();
  if (!until || Number(until) <= t || Number(until) > t + HL_DAYS * DAY + 60_000) throw new Error("the approval does not expire within 30 days; refusing");
  if (String(td.message.agentAddress).toLowerCase() !== r.agentAddress.toLowerCase()) throw new Error("approval names a different key than offered; refusing");
  const signature = await masterSigner(m).signTypedData(td as never);
  remember(r.agentAddress);
  lastAgent = r.agentAddress;
  await enclaveCall(m, "POST", `/v1/masters/${m.address.toLowerCase()}/agents/active`, { venue: "hl-tradexyz", signature });
}

export async function approveArcus(m: Master, subaccount: number, now: () => number = Date.now): Promise<void> {
  if (!Number.isInteger(subaccount) || subaccount < 0 || subaccount > 9) throw new Error("Arcus sub-account must be 0 to 9");
  const r = await enclaveCall<{ typedData: TypedData }>(m, "POST", `/v1/masters/${m.address.toLowerCase()}/agents`, { venue: "arcus", accountIndex: subaccount });
  const td = reviveTypedData(r.typedData);
  if (Number(td.message.accountIndex) !== subaccount) throw new Error("approval names a different sub-account; refusing");
  const t = now(), vu = Number(td.message.validUntil);
  if (vu < t || vu > t + ARCUS_DAYS * DAY + 60_000) throw new Error("the approval does not expire within 30 days; refusing");
  const signature = await masterSigner(m).signTypedData(td as never);
  await enclaveCall(m, "POST", `/v1/masters/${m.address.toLowerCase()}/agents/active`, { venue: "arcus", signature });
}

export async function setMandate(m: Master, template: string, params: unknown): Promise<`0x${string}`> {
  const r = await enclaveCall<{ mandateHash: `0x${string}` }>(m, "POST", `/v1/masters/${m.address.toLowerCase()}/mandate`, { template, params });
  return r.mandateHash;
}
