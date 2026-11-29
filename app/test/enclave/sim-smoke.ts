// Smoke test through the enclave on the dstack simulator (app/scripts/enclave/smoke.sh runs it). A throwaway test wallet
// only; its key and request key live in SUBROSA_SIM_KEYDIR (mode 600) and are never printed. No chain or venue is
// contacted, so this master never gets a seat (a seat needs a venue to accept an approval). What a master with no
// seat can see is what the run checks, on the seat contract:
//   - a signed POST /agents derives an agent key and answers a ticket; nothing is stored, a second call gives another key;
//   - an unsigned call, and every route but the two agents calls, is answered 401;
//   - POST /agents/active refuses a forged ticket (bad_ticket) and a real ticket with a wrong approval (bad_signature),
//     both before any venue call;
//   - after a container restart a ticket from before it is still the enclave's own: the root the keys and the ticket
//     key derive from comes from the dstack key service, not from a file.
// It is not part of `bun test` or ci-local.
import { createHmac, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { isAddress, type Hex } from "viem";
import { newcomerSignMessage, requestKey, requestMacMessage, REQUEST_EPOCH_UNKNOWN } from "../../../sdk/src/derive";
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
const TICKET_RE = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+$/;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Auth = "signed" | "unsigned" | "mac-only";
/** One request on the seat contract: the newcomer's EIP-191 signature (the two agents calls), or the owner's MAC. */
async function call(method: "GET" | "POST", route: string, body: unknown, auth: Auth): Promise<{ status: number; json: any }> {
  await sleep(3); // a new timestamp for every request
  const raw = method === "GET" ? "" : JSON.stringify(body ?? {});
  const ts = Date.now(), path = `/v1/masters/${master}/${route}`;
  const headers: Record<string, string> = { "cf-ipcountry": "DE" };
  if (method === "POST") headers["content-type"] = "application/json";
  if (auth !== "unsigned") headers["x-subrosa-ts"] = String(ts);
  if (auth === "signed") headers["x-subrosa-sig"] = (await account.signMessage({ message: newcomerSignMessage("POST", path, sha256Hex(raw), ts) })).toLowerCase();
  if (auth === "mac-only") {
    headers["x-subrosa-epoch"] = REQUEST_EPOCH_UNKNOWN;
    headers["x-subrosa-mac"] = createHmac("sha256", Buffer.from(reqKey.slice(2), "hex")).update(requestMacMessage(method, path, sha256Hex(raw), ts, REQUEST_EPOCH_UNKNOWN)).digest("hex");
  }
  const res = await fetch(`${URL_BASE}${path}`, { method, headers, ...(method === "POST" ? { body: raw } : {}) });
  let json: any = null;
  try { json = await res.json(); } catch { /* not JSON */ }
  return { status: res.status, json };
}
const WRONG_APPROVAL = `0x${"11".repeat(65)}`; // well-formed, signed by nobody: refused before any venue call

const health = await (await fetch(`${URL_BASE}/v1/health`)).json() as { ok?: boolean; composeHash?: string };
check(health.ok === true, "health: ok");
check(!!EXPECT && health.composeHash === EXPECT, `health: compose hash is this repo's (${String(health.composeHash).slice(0, 16)}...)`);

if (phase === "first") {
  // 1. a signed /agents derives the agent key and answers the approval and a ticket; the enclave stores nothing
  const a1 = await call("POST", "agents", { venue: "hl-tradexyz" }, "signed");
  check(a1.status === 200 && isAddress(a1.json?.agentAddress ?? "") && !!a1.json?.typedData && TICKET_RE.test(a1.json?.ticket ?? ""), `signed /agents -> ${a1.status}: agent address, approval and ticket`);
  check(!("requestKey" in (a1.json ?? {})) && !JSON.stringify(a1.json ?? {}).toLowerCase().includes(reqKey.slice(2).toLowerCase()), "the reply carries no request key and no request key state");
  const a2 = await call("POST", "agents", { venue: "hl-tradexyz" }, "signed");
  check(a2.status === 200 && isAddress(a2.json?.agentAddress ?? "") && a2.json.agentAddress !== a1.json?.agentAddress, `a second /agents -> ${a2.status}, another agent address (derived from the time, nothing kept)`);
  const old = await call("POST", "agents", { venue: "hl-tradexyz", reqKey }, "signed");
  check(old.status === 400, `the old body (reqKey in /agents) -> ${old.status} (unknown field)`);
  const un = await call("POST", "agents", { venue: "hl-tradexyz" }, "unsigned");
  check(un.status === 401, `unsigned /agents -> ${un.status}`);
  // 2. the activation: a forged ticket and a wrong approval are both refused, before any venue is contacted
  const forged = await call("POST", "agents/active", { ticket: "e30.AAAA", signature: WRONG_APPROVAL, reqKey }, "signed");
  check(forged.status === 400 && forged.json?.error === "bad_ticket", `/agents/active with a forged ticket -> ${forged.status} ${String(forged.json?.error)}`);
  const wrong = await call("POST", "agents/active", { ticket: a1.json?.ticket, signature: WRONG_APPROVAL, reqKey }, "signed");
  check(wrong.status === 400 && wrong.json?.error === "bad_signature", `/agents/active with the real ticket and a wrong approval -> ${wrong.status} ${String(wrong.json?.error)} (the ticket is the enclave's own; no venue call)`);
  if (typeof a1.json?.ticket === "string") writeSecret("ticket", a1.json.ticket);
} else {
  // after a container restart a ticket from before it is still accepted as the enclave's own: the root is derived
  // from the dstack key service again, and the ticket key from the root
  const ticket = existsSync(secretFile("ticket")) ? readFileSync(secretFile("ticket"), "utf8").trim() : "";
  const again = await call("POST", "agents/active", { ticket, signature: WRONG_APPROVAL, reqKey }, "signed");
  check(again.status === 400 && again.json?.error === "bad_signature", `after restart: the ticket from before it is still the enclave's -> ${again.status} ${String(again.json?.error)} (same root, same keys)`);
  const a3 = await call("POST", "agents", { venue: "hl-tradexyz" }, "signed");
  check(a3.status === 200 && TICKET_RE.test(a3.json?.ticket ?? ""), `after restart: signed /agents -> ${a3.status}`);
}
// 3. no seat: every other route is 401, signed, MAC'd or neither (the brake and status belong to a seat)
for (const [method, route, body] of [["POST", "reduce-only", { on: true }], ["GET", "status", null], ["POST", "mandate", { template: "weekend-hedge", params: {} }], ["POST", "tg-link", {}]] as const) {
  const codes: number[] = [];
  for (const auth of ["mac-only", "unsigned"] as const) codes.push((await call(method, route, body, auth)).status);
  check(codes.every((c) => c === 401), `no seat: ${method} /${route} with a MAC, and with nothing -> ${codes.join(", ")}`);
}

if (failed) { console.log(`smoke (${phase}): ${failed} check(s) FAILED`); process.exit(1); }
console.log(`smoke (${phase}): ok`);
