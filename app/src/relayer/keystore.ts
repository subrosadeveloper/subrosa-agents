// Web3 Secret Storage v3 (the Foundry keystore format): scrypt + aes-128-ctr + keccak MAC.
// The service decrypts the hot-wallet key in memory only; nothing here logs or returns the key except to the caller.
import { createCipheriv, createDecipheriv, randomBytes, scryptSync, pbkdf2Sync } from "node:crypto";
import { keccak256, toHex, hexToBytes, type Hex } from "viem";

export function decryptKeystore(json: string, password: string): Hex {
  const k = JSON.parse(json);
  const c = k.crypto ?? k.Crypto;
  if (!c || c.cipher !== "aes-128-ctr") throw new Error("keystore: unsupported cipher");
  const p = c.kdfparams;
  const salt = Buffer.from(p.salt, "hex");
  let dk: Buffer;
  if (c.kdf === "scrypt") dk = scryptSync(password, salt, p.dklen, { N: p.n, r: p.r, p: p.p, maxmem: 256 * p.n * p.r + 1024 * 1024 });
  else if (c.kdf === "pbkdf2") dk = pbkdf2Sync(password, salt, p.c, p.dklen, "sha256");
  else throw new Error("keystore: unsupported kdf");
  const ct = Buffer.from(c.ciphertext, "hex");
  const mac = keccak256(new Uint8Array(Buffer.concat([dk.subarray(16, 32), ct]))).slice(2);
  if (mac !== String(c.mac).toLowerCase()) throw new Error("keystore: wrong password or corrupt file");
  const d = createDecipheriv("aes-128-ctr", dk.subarray(0, 16), Buffer.from(c.cipherparams.iv, "hex"));
  return toHex(Buffer.concat([d.update(ct), d.final()]));
}

/** Test and dev helper: writes the same format (scrypt n=8192, as Foundry). */
export function encryptKeystore(key: Hex, password: string): string {
  const salt = randomBytes(32), iv = randomBytes(16);
  const n = 8192, r = 8, p = 1, dklen = 32;
  const dk = scryptSync(password, salt, dklen, { N: n, r, p, maxmem: 256 * n * r + 1024 * 1024 });
  const e = createCipheriv("aes-128-ctr", dk.subarray(0, 16), iv);
  const ct = Buffer.concat([e.update(Buffer.from(hexToBytes(key))), e.final()]);
  const mac = keccak256(new Uint8Array(Buffer.concat([dk.subarray(16, 32), ct]))).slice(2);
  return JSON.stringify({
    version: 3, id: randomBytes(16).toString("hex"),
    crypto: { cipher: "aes-128-ctr", cipherparams: { iv: iv.toString("hex") }, ciphertext: ct.toString("hex"),
      kdf: "scrypt", kdfparams: { dklen, n, r, p, salt: salt.toString("hex") }, mac },
  });
}
