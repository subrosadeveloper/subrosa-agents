// Replay log: one sealed JSONL file per UTC day. Each line is an AEAD box (key derived under `replay/v1`) holding one
// entry; entries form a hash chain (prevHash -> hash) and the day's head {seq, hash} is sealed separately, so editing,
// deleting, reordering or truncating any entry is detected (R5). replay() re-runs decide + plan from the logged
// inputs and compares canonical bytes (R4).
import { existsSync, appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BookState, Decision, Intent } from "../../../sdk/src/policy";
import type { Child } from "../../../sdk/src/exec";
import { canon, sha256Hex, utcDay } from "./canon";
import type { VenueLeg } from "../../../sdk/src/exec";
import { childrenFor, configHash, decide, seedCommit, sliceSeed, type EngineConfig, type Gates } from "./engine";
import { aeadOpen, aeadSeal, fromUtf8, utf8, type Sealer } from "./sealer";

export type EntryKind = "decide" | "send" | "cancel" | "event";
export interface DecideInputs { intent: Intent; book: BookState; configHash: `0x${string}`; sliceSeedCommit: `0x${string}`; gates: Gates; legs?: VenueLeg[] }
export interface ReplayEntry {
  seq: number; prevHash: `0x${string}`; nowMs: number; masterId: string; kind: EntryKind;
  inputs: DecideInputs | null; decision: Decision | null; children: Child[]; venueResults: unknown[];
  hash: `0x${string}`;
}
export type NewEntry = Omit<ReplayEntry, "seq" | "prevHash" | "hash">;

export const genesis = (day: string): `0x${string}` => sha256Hex(`subrosa-replay|${day}`);
export const entryHash = (e: Omit<ReplayEntry, "hash">): `0x${string}` => sha256Hex(canon(e));

export class ReplayLog {
  private key: Uint8Array | null = null;
  private heads = new Map<string, { seq: number; hash: `0x${string}` }>();
  private mem = new Map<string, string[]>();
  private configs = new Map<string, EngineConfig>();

  /** dir = null keeps lines in memory (simulations); otherwise `<dir>/replay/<day>.jsonl`. */
  constructor(private sealer: Sealer, private dir: string | null) { if (dir) mkdirSync(join(dir, "replay"), { recursive: true, mode: 0o700 }); }

  private async k(): Promise<Uint8Array> { return (this.key ??= await this.sealer.deriveKey("replay/v1")); }
  private file(day: string): string { if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("bad day"); return join(this.dir!, "replay", `${day}.jsonl`); }

  async encodeLine(day: string, e: ReplayEntry): Promise<string> { return Buffer.from(aeadSeal(await this.k(), utf8(canon(e)), `replay:${day}`)).toString("base64"); }
  async decodeLine(day: string, line: string): Promise<ReplayEntry> { return JSON.parse(fromUtf8(aeadOpen(await this.k(), Buffer.from(line, "base64"), `replay:${day}`))); }

  async lines(day: string): Promise<string[]> {
    if (!this.dir) return [...(this.mem.get(day) ?? [])];
    const f = this.file(day);
    return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean) : [];
  }
  /** Test and recovery hook: overwrite a day's raw lines (used by the tamper tests to play an insider). */
  async writeLines(day: string, lines: string[], o: { resealHead?: boolean } = {}): Promise<void> {
    if (!this.dir) this.mem.set(day, [...lines]);
    else writeFileSync(this.file(day), lines.map((l) => l + "\n").join(""), { mode: 0o600 });
    this.heads.delete(day);
    if (o.resealHead && lines.length) {
      const last = await this.decodeLine(day, lines[lines.length - 1]);
      const nh = { seq: last.seq, hash: last.hash };
      if (this.dir) await this.sealer.seal(`replay/head/${day}`, utf8(JSON.stringify(nh)));
      else this.memHeads.set(day, nh);
    }
  }

  private async head(day: string): Promise<{ seq: number; hash: `0x${string}` }> {
    const h = this.heads.get(day);
    if (h) return h;
    const name = `replay/head/${day}`;
    const v = (await this.sealer.has(name)) ? JSON.parse(fromUtf8(await this.sealer.unseal(name))) : { seq: -1, hash: genesis(day) };
    this.heads.set(day, v);
    return v;
  }

  async putConfig(c: EngineConfig): Promise<`0x${string}`> {
    const h = configHash(c);
    if (!this.configs.has(h)) {
      this.configs.set(h, structuredClone(c));
      if (!(await this.sealer.has(`config/${h}`))) await this.sealer.seal(`config/${h}`, utf8(canon(c)));
    }
    return h;
  }
  async getConfig(h: string): Promise<EngineConfig> {
    const hit = this.configs.get(h);
    if (hit) return hit;
    const c = JSON.parse(fromUtf8(await this.sealer.unseal(`config/${h}`))) as EngineConfig;
    if (configHash(c) !== h) throw new Error("config hash mismatch");
    this.configs.set(h, c);
    return c;
  }

  async append(n: NewEntry): Promise<ReplayEntry> {
    const day = utcDay(n.nowMs);
    const h = await this.head(day);
    const body = { ...n, seq: h.seq + 1, prevHash: h.hash };
    const e: ReplayEntry = { ...body, hash: entryHash(body) };
    const line = await this.encodeLine(day, e);
    if (this.dir) appendFileSync(this.file(day), line + "\n", { mode: 0o600 });
    else { const a = this.mem.get(day) ?? []; a.push(line); this.mem.set(day, a); }
    const nh = { seq: e.seq, hash: e.hash };
    this.heads.set(day, nh);
    if (this.dir) await this.sealer.seal(`replay/head/${day}`, utf8(JSON.stringify(nh)));
    else this.memHeads.set(day, nh);
    return e;
  }
  private memHeads = new Map<string, { seq: number; hash: `0x${string}` }>();

  /** Decrypts and checks the chain. Throws on the first broken link (with the reason, never with entry contents). */
  async verified(day: string): Promise<ReplayEntry[]> {
    const raw = await this.lines(day);
    const out: ReplayEntry[] = [];
    let prev = genesis(day);
    for (let i = 0; i < raw.length; i++) {
      let e: ReplayEntry;
      try { e = await this.decodeLine(day, raw[i]); } catch { throw new TamperError(`line ${i}: failed authentication`); }
      const { hash, ...body } = e;
      if (e.seq !== i) throw new TamperError(`line ${i}: seq ${e.seq} out of order`);
      if (e.prevHash !== prev) throw new TamperError(`line ${i}: prevHash does not link`);
      if (entryHash(body) !== hash) throw new TamperError(`line ${i}: hash mismatch`);
      if (utcDay(e.nowMs) !== day) throw new TamperError(`line ${i}: entry from another day`);
      prev = hash;
      out.push(e);
    }
    const sealedHead = this.dir
      ? ((await this.sealer.has(`replay/head/${day}`)) ? JSON.parse(fromUtf8(await this.sealer.unseal(`replay/head/${day}`))) : null)
      : (this.memHeads.get(day) ?? null);
    if (sealedHead && (sealedHead.seq !== out.length - 1 || sealedHead.hash !== prev)) throw new TamperError("day head does not match the last entry (truncated or extended)");
    if (!sealedHead && out.length) throw new TamperError("day head missing");
    return out;
  }
}

export class TamperError extends Error {}

export interface ReplayResult { entries: number; decisions: number; mismatches: number; tampered: string | null }

/** Re-runs every decide entry of `day` from its logged inputs; the seed is recomputed from the sealed seed key. */
export async function replayDay(log: ReplayLog, seedKey: Uint8Array, day: string): Promise<ReplayResult> {
  let entries: ReplayEntry[];
  try { entries = await log.verified(day); } catch (e) {
    if (e instanceof TamperError) return { entries: 0, decisions: 0, mismatches: 0, tampered: e.message };
    throw e;
  }
  let mismatches = 0, decisions = 0;
  for (const e of entries) {
    if (e.kind !== "decide" || !e.inputs) continue;
    decisions++;
    const cfg = await log.getConfig(e.inputs.configHash);
    const seed = sliceSeed(seedKey, e.masterId, e.nowMs);
    if (seedCommit(seed) !== e.inputs.sliceSeedCommit) { mismatches++; continue; }
    const d = decide(e.inputs.intent, e.inputs.book, cfg, e.nowMs, e.inputs.gates);
    const ch = childrenFor(d, e.inputs.intent, cfg, seed, e.masterId, e.nowMs, e.inputs.legs);
    if (canon(d) !== canon(e.decision) || canon(ch) !== canon(e.children)) mismatches++;
  }
  return { entries: entries.length, decisions, mismatches, tampered: null };
}

let bound: { log: ReplayLog; seedKey: Uint8Array } | null = null;
export function bindReplay(log: ReplayLog, seedKey: Uint8Array): void { bound = { log, seedKey }; }
/** Interface entry point: replays one UTC day of the bound service's log. */
export async function replay(day: string): Promise<{ entries: number; mismatches: number; tampered: string | null }> {
  if (!bound) throw new Error("replay log not bound");
  const r = await replayDay(bound.log, bound.seedKey, day);
  return { entries: r.entries, mismatches: r.mismatches, tampered: r.tampered };
}
