// Splits a 65-byte secp256k1 signature into r, s and v (v as 27/28 hex), the shape venue APIs and exit tools want.
export function splitSig(sig: `0x${string}`): { r: `0x${string}`; s: `0x${string}`; v: `0x${string}` } {
  if (!/^0x[0-9a-fA-F]{130}$/.test(sig)) throw new Error("signature must be 65 bytes");
  let v = parseInt(sig.slice(130, 132), 16);
  if (v < 27) v += 27;
  return { r: `0x${sig.slice(2, 66)}`, s: `0x${sig.slice(66, 130)}`, v: `0x${v.toString(16)}` };
}
