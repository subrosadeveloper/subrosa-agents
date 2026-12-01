// Launch item A (2026-12-01): the Statements page opt-in registers the account with the statements service once:
// POST /v1/holders with the account tag and the statement PUBLIC key (never the receipt secret, the root or a private
// key), signed by the master over the enclave's newcomer message.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { keccak256, recoverMessageAddress } from "viem";
import { statementKeyPair } from "../../../sdk/src/statementkey";
import { newcomerSignMessage, receiptSecret, rootFromSignature } from "../../../sdk/src/derive";
import { clear, derive, currentMasters } from "../../src/wiring/session";
import { HOLDERS_PATH, _resetRegisteredForTests, registerForStatements } from "../../src/wiring/statements";
import { sha256Hex } from "../../src/wiring/auth";
import { ActionsContext, type Actions } from "../../src/wiring/actions";
import { Statements } from "../../src/pages/Statements";
import { setup } from "./helpers";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); clear(); _resetRegisteredForTests(); });

describe("statements opt-in", () => {
  it("posts the tag and the statement public key, signed by the master, and only once", async () => {
    const f = setup();
    await derive();
    vi.stubEnv("VITE_STATEMENTS_URL", "http://statements.test");
    const root = rootFromSignature(f.lastSig()!);
    const m = currentMasters()[0];
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response(JSON.stringify({ ok: true })); }));
    await registerForStatements(m, () => 1_800_000_000_000);
    await registerForStatements(m, () => 1_800_000_000_001);
    expect(calls.length).toBe(1);
    const { url, init } = calls[0];
    expect(url).toBe(`http://statements.test${HOLDERS_PATH}`);
    const raw = String(init.body), body = JSON.parse(raw);
    expect(Object.keys(body).sort()).toEqual(["label", "master", "statementPublicKey", "tag", "venues"]);
    expect(body.tag).toBe(keccak256(receiptSecret(root, 0)));
    expect(body.statementPublicKey).toBe(statementKeyPair(root, 0).publicKey);
    expect(raw).not.toContain(receiptSecret(root, 0).slice(2));
    expect(raw).not.toContain(root.slice(2));
    const h = init.headers as Record<string, string>;
    expect(h["x-subrosa-ts"]).toBe("1800000000000");
    const who = await recoverMessageAddress({ message: newcomerSignMessage("POST", HOLDERS_PATH, sha256Hex(raw), 1_800_000_000_000), signature: h["x-subrosa-sig"] as `0x${string}` });
    expect(who).toBe(m.address);
  });

  it("a refusal says what to do and allows another try", async () => {
    setup();
    await derive();
    vi.stubEnv("VITE_STATEMENTS_URL", "http://statements.test");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: "not_seated" }), { status: 403 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(registerForStatements(currentMasters()[0])).rejects.toThrow(/Approve an agent/);
    await expect(registerForStatements(currentMasters()[0])).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("the Statements page calls the opt-in once and then shows it is on", async () => {
    const optInStatements = vi.fn(async () => {});
    const act = { optInStatements, decrypt: vi.fn() } as unknown as Actions;
    render(<MemoryRouter><ActionsContext.Provider value={act}><Statements state={{ statements: [] } as never} /></ActionsContext.Provider></MemoryRouter>);
    const b = screen.getByRole("button", { name: "Turn on statements for this account" });
    fireEvent.click(b);
    fireEvent.click(b);
    await waitFor(() => expect(screen.getByRole("button", { name: "Statements are on for this account" })).toBeDisabled());
    fireEvent.click(screen.getByRole("button", { name: "Statements are on for this account" }));
    expect(optInStatements).toHaveBeenCalledTimes(1);
  });
});
