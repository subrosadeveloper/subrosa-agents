// Parent order -> child orders. Sizes, gaps, venue and account are randomised from a sealed seed so the
// book has no fixed rhythm or round-number fingerprint to copy, but the plan is deterministic for audit.
import { rng, between } from "./rng";
import type { VenueId } from "./policy";

export interface VenueLeg { id: VenueId; weight: number; maxUsd: number }

export interface SliceConfig {
  seed: string;
  slices: [number, number]; //      min/max child count
  sizeJitter: number; //            0.35 = each child +/-35% around the even split
  gapSec: [number, number]; //      delay between children
  venues: VenueLeg[];
  accounts: string[]; //            unlinked owner accounts that may carry this order
  minChildUsd: number;
  maxAccountUsd?: number; //       cap per account for this parent, so no single account carries an outsized footprint
}

export interface Child { atMs: number; venue: VenueId; account: string; usd: number }

const cents = (x: number) => Math.round(x * 100);

export function plan(parentUsd: number, cfg: SliceConfig, startMs: number): Child[] {
  if (!cfg.venues.length || !cfg.accounts.length) throw new Error("no venues or accounts");
  const r = rng(`${cfg.seed}|${parentUsd}|${startMs}`);
  const total = cents(parentUsd);
  const cap = cfg.venues.reduce((a, v) => a + cents(v.maxUsd), 0);
  if (total > cap) throw new Error("parent exceeds venue capacity");

  const maxBySize = Math.max(1, Math.floor(total / cents(cfg.minChildUsd)));
  const n = Math.max(1, Math.min(maxBySize, Math.round(between(r, cfg.slices[0], cfg.slices[1]))));

  // jittered weights -> integer cents that sum exactly to the parent
  const w = Array.from({ length: n }, () => 1 + between(r, -cfg.sizeJitter, cfg.sizeJitter));
  const ws = w.reduce((a, b) => a + b, 0);
  // every child gets the minimum first; the jittered weights only spread the remainder, so no child can fall below minChildUsd
  const floorC = Math.min(cents(cfg.minChildUsd), Math.floor(total / n));
  const spread = total - floorC * n;
  const sizes = w.map((x) => floorC + Math.floor((x / ws) * spread));
  sizes[sizes.length - 1] += total - sizes.reduce((a, b) => a + b, 0);

  // venue per child: weighted draw among venues with room left
  const room = new Map(cfg.venues.map((v) => [v.id, cents(v.maxUsd)]));
  const acctRoom = new Map(cfg.accounts.map((a) => [a, cfg.maxAccountUsd ? cents(cfg.maxAccountUsd) : Infinity]));
  if (cfg.maxAccountUsd && total > cents(cfg.maxAccountUsd) * cfg.accounts.length) throw new Error("parent exceeds account capacity");
  const out: Child[] = [];
  let t = startMs;
  let lastAcct = "";
  for (const sz of sizes) {
    let left = sz;
    while (left > 0) {
      const open = cfg.venues.filter((v) => (room.get(v.id) ?? 0) > 0);
      const tw = open.reduce((a, v) => a + v.weight, 0);
      let pick = between(r, 0, tw), v = open[open.length - 1];
      for (const o of open) { if ((pick -= o.weight) <= 0) { v = o; break; } }
      // account: random among those with room, never the same account twice in a row when there is a choice
      const withRoom = cfg.accounts.filter((a) => acctRoom.get(a)! > 0);
      const pool = withRoom.length > 1 ? withRoom.filter((a) => a !== lastAcct) : withRoom;
      const account = pool[Math.floor(r() * pool.length)];
      const take = Math.min(left, room.get(v.id)!, acctRoom.get(account)!);
      room.set(v.id, room.get(v.id)! - take);
      acctRoom.set(account, acctRoom.get(account)! - take);
      lastAcct = account;
      out.push({ atMs: Math.round(t), venue: v.id, account, usd: take / 100 });
      left -= take;
    }
    t += between(r, cfg.gapSec[0], cfg.gapSec[1]) * 1000;
  }
  return out;
}
