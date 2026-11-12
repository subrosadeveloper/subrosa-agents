// R8: only the 09 reporter signer posts; the job refuses to start if the reporter address differs from the book's
// reporter on chain; with a rotation to it pending, it waits and alerts.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MemorySealer } from "../../src/enclave/sealer";
import { KeyVault, type ReporterSigner } from "../../src/enclave/vault";
import { postEpoch, ReporterRoleError } from "../../src/statements/chain";
import { sealBundle } from "../../src/statements/build";
import { ReporterMismatchError } from "../../src/statements/job";
import { chainSetup, D, fund, makeJob, memReporter, openBook, queueRotation } from "./helpers";

let s: Awaited<ReturnType<typeof chainSetup>>;
beforeAll(async () => { s = await chainSetup(); }, 60_000);
afterAll(async () => { await s?.a.stop(); });
const NOW = D("2026-11-03") + 900_000;

describe("R8 reporter key", () => {
  test("a reporter that is not the book's: checkReporter and runJob refuse, nothing posted", async () => {
    const other = await memReporter();
    await fund(s.a, other.address);
    const { job } = makeJob({ bookId: s.bookId, board: s.board, reporter: other });
    await expect(job.checkReporter()).rejects.toBeInstanceOf(ReporterMismatchError);
    await expect(job.runJob(NOW)).rejects.toBeInstanceOf(ReporterMismatchError);
    expect((await s.board.book(s.bookId)).lastEpoch).toBe(0);
  });

  test("rotation to us pending: wait and alert, no post", async () => {
    const next = await memReporter();
    await fund(s.a, next.address);
    const id = await openBook(s.a, s.boardAddr, s.reporter.address);
    await queueRotation(s.a, s.boardAddr, id, next.address);
    const { job, alerts } = makeJob({ bookId: id, board: s.board, reporter: next });
    expect(await job.checkReporter()).toBe("rotation-pending");
    expect(await job.runJob(NOW)).toEqual({ posted: [], skipped: "reporter rotation pending" });
    expect(alerts).toEqual(["reporter rotation pending: statements wait until it applies"]);
    expect((await s.board.book(id)).lastEpoch).toBe(0);
  });

  test("the vault's reporter (reporter/v1) posts; a venue-tagged or untagged signer is refused before signing", async () => {
    const vault = await KeyVault.open(new MemorySealer());
    const rep = await vault.reporter();
    expect(rep.role).toBe("reporter");
    const b = sealBundle(s.bookId, 1, "2026-11-02", []);
    const venueLike = { ...rep, role: "venue", venue: "hl-tradexyz", masterId: "0x1" } as unknown as ReporterSigner;
    await expect(postEpoch(b, venueLike, s.board)).rejects.toBeInstanceOf(ReporterRoleError);
    const plain = { address: rep.address, signTypedData: rep.signTypedData } as unknown as ReporterSigner;
    await expect(postEpoch(b, plain, s.board)).rejects.toBeInstanceOf(ReporterRoleError);
    const { job } = makeJob({ bookId: s.bookId, board: s.board, reporter: s.reporter });
    expect(await job.runJob(NOW)).toEqual({ posted: [1], skipped: "" });
  });

  test("source: the statements code never reaches a venue signer or the vault's agent keys", () => {
    for (const f of ["job.ts", "chain.ts", "build.ts", "content.ts", "main.ts"]) {
      const src = readFileSync(join(import.meta.dir, "../../src/statements", f), "utf8");
      expect(src).not.toMatch(/vault\.signer\(|newEvmAgent|newArcusAgent|VenueSigner/);
    }
  });
});
