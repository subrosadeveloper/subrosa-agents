// Canonical JSON (sorted keys, no whitespace) and sha256 helpers. Replay compares canonical bytes.
import { createHash } from "node:crypto";

export function canon(x: unknown): string {
  if (x === undefined) return "null";
  if (x === null || typeof x !== "object") {
    if (typeof x === "number" && !Number.isFinite(x)) return "null";
    return JSON.stringify(x);
  }
  if (Array.isArray(x)) return `[${x.map(canon).join(",")}]`;
  const o = x as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canon(o[k])}`).join(",")}}`;
}

export const sha256Hex = (s: string | Uint8Array): `0x${string}` => `0x${createHash("sha256").update(s).digest("hex")}`;

export const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
