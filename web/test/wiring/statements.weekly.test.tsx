// Claim 5: the Plus weekly performance attestation is read from its own book under /v1/weekly, checked against its own
// root on chain and decrypted in this browser; the Statements page shows it.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { buildEpoch } from "../../../sdk/src/receipts";
import { statementKeyPair } from "../../../sdk/src/statementkey";
import { receiptSecret, rootFromSignature } from "../../../sdk/src/derive";
import { clear, derive, currentMasters } from "../../src/wiring/session";
import { loadStatements } from "../../src/wiring/statements";
import { _setClientForTests } from "../../src/wiring/factory";
import { ActionsContext, type Actions } from "../../src/wiring/actions";
import { Statements } from "../../src/pages/Statements";
import { setup } from "./helpers";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); clear(); _setClientForTests(null); });
const WEEKLY = ("0x" + "e1".repeat(32)) as `0x${string}`;

describe("claim 5: weekly attestation in the web app", () => {
  it("fetches /v1/weekly/epochs/N/bundle, checks the weekly root and decrypts the holder's own entry", async () => {
    const f = setup();
    await derive();
    vi.stubEnv("VITE_STATEMENTS_URL", "http://statements.test");
    const root = rootFromSignature(f.lastSig()!);
    const m = currentMasters()[0];
    const stmt = { kind: "weekly", day: "2026-11-24", to: "2026-11-30" } as never;
    const e = buildEpoch(WEEKLY, 2, [0, 1].map((i) => ({ secret: receiptSecret(root, i), recipientPublicKey: statementKeyPair(root, i).publicKey, statement: stmt })), () => 0.3);
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (u: string) => { urls.push(u); return new Response(JSON.stringify({ bookId: WEEKLY, epoch: 2, day: "2026-11-24", root: e.root, dataHash: "0x" + "cd".repeat(32), count: 2, items: e.items })); }));
    const reads: unknown[] = [];
    _setClientForTests({ readContract: async (a: { args: unknown[] }) => { reads.push(a.args); return [e.root, "0x" + "00".repeat(32), 1n, 2]; } } as never);
    const r = await loadStatements(m, 2, { chainId: 31337, book: "weekly" });
    expect(urls).toEqual(["http://statements.test/v1/weekly/epochs/2/bundle"]);
    expect((reads[0] as unknown[])[0]).toBe(WEEKLY); // the root is read for the weekly book, not the daily one
    expect(r.proofOk).toBe(true);
    expect(r.statement).toEqual({ kind: "weekly", day: "2026-11-24", to: "2026-11-30" });
    expect(r.file.bundleUrl).toBe("http://statements.test/v1/weekly/epochs/2/bundle");
    vi.unstubAllGlobals();
  });

  it("the Statements page decrypts the chosen week through decryptWeekly and shows it", async () => {
    const decryptWeekly = vi.fn(async () => ({ statement: { kind: "weekly", pnlUsd: "12.5" }, proofOk: true }));
    const state = { statements: [] } as never;
    render(<MemoryRouter><ActionsContext.Provider value={{ decrypt: vi.fn(), decryptWeekly } as unknown as Actions}><Statements state={state} /></ActionsContext.Provider></MemoryRouter>);
    expect(screen.getByRole("heading", { name: "Weekly performance attestation" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Week"), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Decrypt week 3" }));
    await waitFor(() => expect(screen.getByText(/Proof checked against the weekly root on chain/)).toBeTruthy());
    expect(decryptWeekly).toHaveBeenCalledWith(3);
  });

  it("a holder not on Plus sees why, never an empty statement", async () => {
    const decryptWeekly = vi.fn(async () => { throw new Error("This account has no weekly attestation that week (it is part of Plus)."); });
    render(<MemoryRouter><ActionsContext.Provider value={{ decrypt: vi.fn(), decryptWeekly } as unknown as Actions}><Statements state={{ statements: [] } as never} /></ActionsContext.Provider></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: "Decrypt week 1" }));
    await waitFor(() => expect(screen.getByText(/part of Plus/)).toBeTruthy());
  });
});
