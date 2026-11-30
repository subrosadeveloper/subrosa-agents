// Spec B§7 "the holder downloads the blob bundle": Download JSON saves the full statement, the sealed entry with its
// bundle reference, and the proof, as the statements service returned them. Before this it held epoch, day, status.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { buildEpoch } from "../../../sdk/src/receipts";
import { statementKeyPair } from "../../../sdk/src/statementkey";
import { receiptSecret, rootFromSignature } from "../../../sdk/src/derive";
import { clear, derive, currentMasters } from "../../src/wiring/session";
import { loadStatements, type Bundle } from "../../src/wiring/statements";
import { _setClientForTests } from "../../src/wiring/factory";
import { ActionsContext, type Actions } from "../../src/wiring/actions";
import { Statements } from "../../src/pages/Statements";
import { setup } from "./helpers";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); clear(); _setClientForTests(null); });
const BOOK = ("0x" + "b0".repeat(32)) as `0x${string}`;

describe("B§7 statement download", () => {
  it("the saved file holds the statement, the sealed entry, the bundle reference and the proof", async () => {
    const f = setup();
    await derive();
    vi.stubEnv("VITE_STATEMENTS_URL", "http://statements.test");
    const root = rootFromSignature(f.lastSig()!);
    const m = currentMasters()[0];
    const stmt = { day: "2026-11-10", navUsd: "100" } as never;
    const e = buildEpoch(BOOK, 7, [0, 2, 3].map((i) => ({ secret: receiptSecret(root, i), recipientPublicKey: statementKeyPair(root, i).publicKey, statement: stmt })), () => 0.3);
    const bundle = { bookId: BOOK, epoch: 7, day: "2026-11-10", root: e.root, dataHash: "0x" + "cd".repeat(32), count: 3, items: e.items } as unknown as Bundle;
    _setClientForTests({ readContract: async () => [e.root, "0x" + "00".repeat(32), 1n, 3] } as never);
    const decrypt = vi.fn(() => loadStatements(m, 7, { chainId: 31337, bundle }));
    let href = "", name = "";
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { href = this.href; name = this.download; });
    const state = { statements: [{ epoch: 7, period: "2026-11-10", proof: "pending" }] } as never;
    render(<MemoryRouter><ActionsContext.Provider value={{ decrypt } as unknown as Actions}><Statements state={state} /></ActionsContext.Provider></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: "Download JSON for epoch 7" }));
    await waitFor(() => expect(href).not.toBe(""));
    expect(name).toBe("statement-7.json");
    const file = JSON.parse(decodeURIComponent(href.replace(/^data:application\/json,/, "")));
    const mine = e.items.find((i: { tag: string }) => i.tag === file.tag)!;
    expect(file.statement).toEqual({ day: "2026-11-10", navUsd: "100" });
    expect(file.proofOk).toBe(true);
    expect(file.sealed).toEqual(mine.sealed);
    expect(file.proof).toEqual(mine.proof);
    expect(file).toMatchObject({ epoch: 7, day: "2026-11-10", bookId: BOOK, root: e.root, dataHash: "0x" + "cd".repeat(32), count: 3, bundleUrl: "http://statements.test/v1/epochs/7/bundle" });
    expect(file.payloadHash).toMatch(/^0x[0-9a-f]{64}$/);
  });
});
