// D81: weekly Plus tags across containers. The trading enclave keeps each master's subscription tag sealed under
// sub/<master> (subscription.ts) and also writes the same tag as a small plain file in the `subtags` volume, which the
// statements reporter mounts read-only. The file holds the tag only (keccak256(subSecret), computed by the enclave from
// the secret the user's device sent, GATE2-M1; the Paid events naming it are public on chain): no key, no secret
// (the subSecret is never written anywhere), no sealed data. The keeper gets
// no mount. One file per master, named by its lowercase address, content exactly the 0x-prefixed lowercase tag.
// The writer only runs after the sealed put (so only after a seat exists), writes a temp file with mode 640 and
// renames it into place (a reader never sees half a tag). The reader fails closed: a missing file, a symlink, a file
// of the wrong size or a malformed or zero tag is no tag, so the weekly check is false for that master.
import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { getAddress, type Hex } from "viem";
import type { TagBook } from "./subscription";

const TAG_RE = /^0x[0-9a-f]{64}$/;
const ZERO_TAG = `0x${"0".repeat(64)}`;
const TAG_BYTES = 66;
export const SUBTAG_FILE_MODE = 0o640;

const fileOf = (dir: string, master: string) => join(dir, getAddress(master).toLowerCase());

/** Read-only view of the tags directory (the reporter's). put always throws: the reporter never writes tags. */
export function fileTagReader(dir: string): TagBook {
  if (!isAbsolute(dir)) throw new Error("subscription tags dir must be an absolute path");
  return {
    async get(m) {
      try {
        const p = fileOf(dir, m);
        const st = await lstat(p);
        if (!st.isFile() || st.size !== TAG_BYTES) return null;
        const t = await readFile(p, "utf8");
        return TAG_RE.test(t) && t !== ZERO_TAG ? (t as Hex) : null;
      } catch {
        return null; // missing file, unreadable file or a bad master: no tag (fail closed)
      }
    },
    async put() { throw new Error("the subscription tags reader is read-only"); },
  };
}

/** The writer side (the trading enclave's): get reads the file back with the same checks, put writes it atomically. */
export function fileTagBook(dir: string): TagBook {
  const reader = fileTagReader(dir);
  return {
    get: reader.get,
    async put(m, tag) {
      const t = tag.toLowerCase();
      if (!TAG_RE.test(t) || t === ZERO_TAG) throw new Error("bad subscription tag");
      const p = fileOf(dir, m);
      await mkdir(dir, { recursive: true, mode: 0o750 });
      const tmp = join(dir, `.tmp-${randomBytes(8).toString("hex")}`);
      try {
        const fh = await open(tmp, "wx", SUBTAG_FILE_MODE);
        try { await fh.writeFile(t, "utf8"); await fh.sync(); } finally { await fh.close(); }
        await chmod(tmp, SUBTAG_FILE_MODE); // the umask may have narrowed the open mode
        await rename(tmp, p);
      } catch (e) {
        await unlink(tmp).catch(() => undefined);
        throw e;
      }
    },
  };
}

/** The trading enclave's tag book: the sealed book stays the truth (the plan gate reads it); every sealed put is
 *  followed by the file write, and `mirror` re-writes a file that is missing or differs from the sealed tag (a tag
 *  sealed before the volume existed reaches the reporter on the owner's next tagged request). */
export function mirroredTagBook(sealed: TagBook, file: TagBook): TagBook & { mirror(master: string, tag: Hex): Promise<void> } {
  return {
    get: sealed.get,
    async put(m, tag) {
      await sealed.put(m, tag);
      await file.put(m, tag);
    },
    async mirror(m, tag) {
      if ((await sealed.get(m)) !== tag.toLowerCase()) return; // only ever what is sealed
      if ((await file.get(m)) !== tag.toLowerCase()) await file.put(m, tag);
    },
  };
}
