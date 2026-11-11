import { createHash } from "node:crypto";

/** Deterministic PRNG (sfc32) seeded from SHA-256 of a string, so a run's randomisation is reproducible
 *  inside the enclave and auditable later, but unpredictable to anyone without the seed. */
export function rng(seed: string): () => number {
  const h = createHash("sha256").update(seed).digest();
  let a = h.readUInt32LE(0), b = h.readUInt32LE(4), c = h.readUInt32LE(8), d = h.readUInt32LE(12);
  const next = () => {
    a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0;
    let t = (a + b) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    d = (d + 1) | 0;
    t = (t + d) | 0;
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
  for (let i = 0; i < 12; i++) next();
  return next;
}

export const between = (r: () => number, lo: number, hi: number) => lo + (hi - lo) * r();
