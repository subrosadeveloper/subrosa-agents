// Keccak-256 (the Ethereum variant, 0x01 padding), written out so the mandate module needs no package of its own.
// Inputs are a few hundred bytes of canonical JSON, so plain BigInt lanes are fast enough. Cross-checked against
// viem in keccak.test.ts.

const MASK = (1n << 64n) - 1n;
const rotl = (x: bigint, n: number): bigint => (n === 0 ? x : ((x << BigInt(n)) | (x >> BigInt(64 - n))) & MASK);

// Round constants from the LFSR in the Keccak reference (CompactFIPS202).
const RC: bigint[] = (() => {
  const out: bigint[] = [];
  let r = 1;
  for (let round = 0; round < 24; round++) {
    let rc = 0n;
    for (let j = 0; j < 7; j++) {
      r = ((r << 1) ^ ((r >> 7) * 0x71)) % 256;
      if (r & 2) rc ^= 1n << BigInt((1 << j) - 1);
    }
    out.push(rc);
  }
  return out;
})();

function permute(s: bigint[]): void {
  // s[x + 5y]
  for (let round = 0; round < 24; round++) {
    const c = [0, 1, 2, 3, 4].map((x) => s[x] ^ s[x + 5] ^ s[x + 10] ^ s[x + 15] ^ s[x + 20]);
    for (let x = 0; x < 5; x++) {
      const d = c[(x + 4) % 5] ^ rotl(c[(x + 1) % 5], 1);
      for (let y = 0; y < 5; y++) s[x + 5 * y] ^= d;
    }
    let x = 1, y = 0;
    let cur = s[x + 5 * y];
    for (let t = 0; t < 24; t++) {
      const nx = y, ny = (2 * x + 3 * y) % 5;
      x = nx; y = ny;
      const tmp = s[x + 5 * y];
      s[x + 5 * y] = rotl(cur, (((t + 1) * (t + 2)) / 2) % 64);
      cur = tmp;
    }
    for (let yy = 0; yy < 5; yy++) {
      const row = [0, 1, 2, 3, 4].map((xx) => s[xx + 5 * yy]);
      for (let xx = 0; xx < 5; xx++) s[xx + 5 * yy] = row[xx] ^ (~row[(xx + 1) % 5] & MASK & row[(xx + 2) % 5]);
    }
    s[0] ^= RC[round];
  }
}

export function keccak256(data: Uint8Array): `0x${string}` {
  const rate = 136;
  const s: bigint[] = new Array(25).fill(0n);
  const padded = new Uint8Array(Math.floor(data.length / rate) * rate + rate);
  padded.set(data);
  padded[data.length] ^= 0x01;
  padded[padded.length - 1] ^= 0x80;
  for (let off = 0; off < padded.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) {
      let lane = 0n;
      for (let b = 7; b >= 0; b--) lane = (lane << 8n) | BigInt(padded[off + i * 8 + b]);
      s[i] ^= lane;
    }
    permute(s);
  }
  let hex = "";
  for (let i = 0; i < 4; i++) for (let b = 0; b < 8; b++) hex += Number((s[i] >> BigInt(8 * b)) & 0xffn).toString(16).padStart(2, "0");
  return `0x${hex}`;
}

export const keccakUtf8 = (s: string): `0x${string}` => keccak256(new TextEncoder().encode(s));
