// Local development sealer. NOT for production: the Dockerfile deletes this file from the image, and the constructor
// refuses NODE_ENV=production. Its root secret is a random 32-byte file (mode 600) in the data dir, which must be
// outside every repository (tests use ~/.subrosa/enclave-test/).
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FileSealer, SealError, hmac } from "./sealer";
import { sealerEnv } from "../config";

export class DevSealer extends FileSealer {
  readonly kind = "dev" as const;
  private root: Uint8Array;
  constructor(dir: string) {
    if (sealerEnv().NODE_ENV === "production") throw new SealError("DevSealer refuses NODE_ENV=production");
    super(dir);
    const f = join(dir, "dev-root.key");
    if (!existsSync(f)) writeFileSync(f, randomBytes(32), { mode: 0o600 });
    this.root = new Uint8Array(readFileSync(f));
    if (this.root.length !== 32) throw new SealError("dev root must be 32 bytes");
  }
  async deriveKey(path: string): Promise<Uint8Array> {
    if (!path) throw new SealError("empty key path");
    return hmac(this.root, `derive|${path}`);
  }
}
