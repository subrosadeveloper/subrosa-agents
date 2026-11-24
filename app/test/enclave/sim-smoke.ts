// Smoke test through the enclave on the dstack simulator (scripts/enclave/smoke.sh runs it). A throwaway test wallet
// only; its key and request key live in SUBROSA_SIM_KEYDIR (mode 600) and are never printed. No chain or venue is
// contacted: /agents only creates a sealed agent key and returns the approval for the user to sign.
// PHASE C (wire contract): this script still speaks the contract before seats (a signature on every call, the
// request key in /agents). On the seat contract a master with no seat gets 401 outside the two agents calls, and a
// seat needs a venue to accept an approval, which the simulator run has no funded account for. It is not part of
// `bun test` or ci-local; scripts/enclave/smoke.sh fails on it until it is rewritten with the web and SDK change.
import { createHmac, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { isAddress, type Hex } from "viem";
import { requestKey } from "../../../sdk/src/derive";
import { sha256Hex } from "../../src/enclave/canon";

const URL_BASE = process.env.SUBROSA_SIM_URL ?? "http://127.0.0.1:48787";
const KEYDIR = process.env.SUBROSA_SIM_KEYDIR;
const EXPECT = process.env.EXPECT_COMPOSE_HASH ?? "";
const phase = process.argv[2] ?? "first";
if (!KEYDIR) { console.error("SUBROSA_SIM_KEYDIR is not set"); process.exit(2); }
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(URL_BASE)) { console.error("refusing: the smoke test only talks to a local simulator"); process.exit(2); }

const secretFile = (name: string) => join(KEYDIR, name);
function writeSecret(name: string, value: string): void {
  mkdirSync(KEYDIR!, { recursive: true, mode: 0o700 });
  writeFileSync(secretFile(name), value, { mode: 0o600 });
  chmodSync(secretFile(name), 0o600);
}
if (phase === "first") {
  writeSecret("master.key", generatePrivateKey());
  writeSecret("root.key", `0x${randomBytes(32).toString("hex")}`);
} else if (!existsSync(secretFile("master.key")) || !existsSync(secretFile("root.key"))) {
  console.error("no test wallet from the first phase"); process.exit(2);
}
const account = privateKeyToAccount(readFileSync(secretFile("master.key"), "utf8").trim() as Hex);
const reqKey = requestKey(readFileSync(secretFile("root.key"), "utf8").trim() as Hex, 0);
const master = account.address.toLowerCase();

let failed = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}`); if (!ok) failed++; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Mac = "good" | "none" | "wrong";
async function signed(method: "GET" | "POST", route: string, body: unknown, mac: Mac): Promise<{ status: number; json: any }> {
  await sleep(3); // a new timestamp, so a new signature, for every request
  const raw = method === "GET" ? "" : JSON.stringify(body ?? {});
  const ts = Date.now(), path = `/v1/masters/${master}/${route}`;
  const msg = `${method}\n${path}\n${sha256Hex(raw)}\n${ts}`;
  const sig = await account.signMessage({ message: msg });
  const headers: Record<string, string> = { "x-subrosa-ts": String(ts), "x-subrosa-sig": sig, "cf-ipcountry": "DE" };
  if (method === "POST") headers["content-type"] = "application/json";
  if (mac !== "none") {
    const key = mac === "good" ? Buffer.from(reqKey.slice(2), "hex") : randomBytes(32);
    headers["x-subrosa-mac"] = createHmac("sha256", key).update(`${msg}\n${sig.toLowerCase()}`).digest("hex");
  }
  const res = await fetch(`${URL_BASE}${path}`, { method, headers, ...(method === "POST" ? { body: raw } : {}) });
  let json: any = null;
  try { json = await res.json(); } catch { /* not JSON */ }
  return { status: res.status, json };
}

const health = await (await fetch(`${URL_BASE}/v1/health`)).json() as { ok?: boolean; composeHash?: string };
check(health.ok === true, "health: ok");
check(!!EXPECT && health.composeHash === EXPECT, `health: compose hash is this repo's (${String(health.composeHash).slice(0, 16)}...)`);

if (phase === "first") {
  // 1. first signed /agents: creates the agent key in the sealed vault and registers the request key
  const a1 = await signed("POST", "agents", { venue: "hl-tradexyz", reqKey }, "none");
  check(a1.status === 200 && isAddress(a1.json?.agentAddress ?? "") && !!a1.json?.typedData, `sealed key vault create: signed /agents -> ${a1.status}, agent address and approval returned`);
  check(JSON.stringify(a1.json ?? {}).toLowerCase().includes(reqKey.slice(2).toLowerCase()) === false, "the request key is not echoed back");
  // 2. todo 30: a request key is in force only once the master has a live agent (approved by the venue). This run
  // sends nothing to any venue, so the key stays "pending", holds no slot, and the MAC is not asked for yet.
  check(a1.json?.requestKey === "pending", `the reply names the request key state -> ${String(a1.json?.requestKey)} (no approved agent yet)`);
  const noMac = await signed("POST", "agents", { venue: "hl-tradexyz" }, "none");
  check(noMac.status === 200 && isAddress(noMac.json?.agentAddress ?? "") && noMac.json.agentAddress !== a1.json?.agentAddress, `signed /agents with no MAC -> ${noMac.status}, a fresh agent address (key not in force without a live agent)`);
  const a2 = await signed("POST", "agents", { venue: "hl-tradexyz" }, "good");
  check(a2.status === 200 && isAddress(a2.json?.agentAddress ?? ""), `signed /agents with the request MAC -> ${a2.status}`);
  // 3. the brake
  const b1 = await signed("POST", "reduce-only", { on: true }, "good");
  check(b1.status === 200 && b1.json?.ok === true, `brake (reduce-only on), signed with MAC -> ${b1.status}`);
} else {
  // after a container restart the agent key record must come back from the sealed volume (unsealed with the dstack key)
  const s0 = await signed("GET", "status", null, "none");
  const k = (s0.json?.keys ?? []).find((x: any) => x.venue === "hl-tradexyz");
  check(s0.status === 200 && k?.state === "pending", `after restart: status lists the requested agent key -> ${s0.status}, ${String(k?.state)} (the sealed vault survived)`);
  const b2 = await signed("POST", "reduce-only", { on: true }, "good");
  check(b2.status === 200 && b2.json?.ok === true, `after restart: brake with MAC -> ${b2.status}`);
}
// 4. the signed status read (the enclave serves no statements: those come from the statements service)
const st = await signed("GET", "status", null, "good");
check(st.status === 200 && st.json && "mandateHash" in st.json && "positions" in st.json && "killed" in st.json && "keyExpiries" in st.json && "requestKey" in st.json,
  `status fetch (signed read with MAC; statements proper come from the statements service) -> ${st.status}, fields ${st.json ? Object.keys(st.json).join(",") : "-"}`);

if (failed) { console.log(`smoke (${phase}): ${failed} check(s) FAILED`); process.exit(1); }
console.log(`smoke (${phase}): ok`);
