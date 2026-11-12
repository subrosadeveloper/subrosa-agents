import { MemoryStore } from "../../src/bot/store";
import { handleUpdate } from "../../src/bot/core";
import type { BotDeps, EnclaveClient, LinkStatus, TgSend, TgUpdate } from "../../src/bot/types";

export const STATUS: LinkStatus = { mandate: "steady", positions: { AAPL: 40, NVDA: 20, TSLA: 0 }, pnlRounded: -12.4, killed: false, keyExpiries: [{ venue: "hl-tradexyz", daysLeft: 3 }] };
export const TAG = "a".repeat(64);

export class MockEnclave implements EnclaveClient {
  codes = new Map<string, number>(); // code -> expiry ms
  links = new Set<string>(); calls: string[] = []; down = false; n = 0; status_: LinkStatus = STATUS;
  constructor(public clock: () => number) {}
  issue(code: string, ttl = 600_000) { this.codes.set(code, this.clock() + ttl); }
  async redeem(code: string) {
    this.calls.push("redeem"); if (this.down) return { ok: false as const, reason: "down" as const };
    const e = this.codes.get(code);
    if (e === undefined || e < this.clock()) return { ok: false as const, reason: "bad_code" as const };
    this.codes.delete(code); const id = `link${++this.n}`.padEnd(32, "0"); this.links.add(id); return { ok: true as const, linkId: id };
  }
  async status(id: string) { this.calls.push("status"); if (this.down) throw new Error("down"); return this.links.has(id) ? this.status_ : null; }
  async unlink(id: string) { this.calls.push("unlink"); return this.links.delete(id); }
}

export function setup() {
  let t = 1_000_000;
  const clock = { now: () => t, advance: (ms: number) => { t += ms; } };
  const enclave = new MockEnclave(clock.now), store = new MemoryStore(), logs: string[] = [];
  const deps: BotDeps = { store, enclave, cfg: { webOrigin: "https://app.example.org", guideUrl: "https://app.example.org/guide" }, now: clock.now, log: (l) => logs.push(l), tries: new Map() };
  let id = 0;
  const say = async (text: string, chatId = 7, type = "private"): Promise<TgSend[]> => {
    const u: TgUpdate = { update_id: ++id, message: { chat: { id: chatId, type }, text } };
    return handleUpdate(u, deps);
  };
  return { deps, enclave, store, logs, clock, say };
}
