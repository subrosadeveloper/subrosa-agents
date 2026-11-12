import { describe, it, expect, vi, afterEach } from "vitest";
import { createHash } from "node:crypto";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { linkLine, linkTag } from "../src/linkTelegram";
import { LinkTelegram } from "../src/components/LinkTelegram";
import { handleUpdate } from "../../app/src/bot/core";
import type { BotDeps, LinkRow } from "../../app/src/bot/types";

const MASTER = "0x00112233445566778899aabbccddeeff00112233";
const SALT = Uint8Array.from({ length: 16 }, (_, i) => i);
// Computed independently with node:crypto over the same bytes: 16 salt bytes then the 20 address bytes.
const VECTOR = createHash("sha256").update(Buffer.concat([Buffer.from(SALT), Buffer.from(MASTER.slice(2), "hex")])).digest("hex");
const CODE = "K7M2PQ9XWD";

afterEach(() => vi.restoreAllMocks());

function botDeps(rows: LinkRow[]) {
  const redeemed: string[] = [];
  const deps = {
    store: { links: async () => rows, add: async (r: LinkRow) => { rows.push(r); }, removeChat: async () => [], allLinks: async () => rows },
    enclave: { redeem: async (c: string) => { redeemed.push(c); return { ok: true as const, linkId: "l".repeat(32) }; }, status: async () => null, unlink: async () => true },
    cfg: { webOrigin: "https://app.example.org", guideUrl: "https://app.example.org/guide" },
    now: () => 1_000_000, log: () => {}, tries: new Map(),
  } as unknown as BotDeps;
  return { deps, redeemed };
}

describe("link telegram", () => {
  it("the tag matches the bot's check for a known vector from the master address", async () => {
    const tag = linkTag(SALT, MASTER);
    expect(tag).toBe(VECTOR);
    expect(tag).toMatch(/^[0-9a-f]{64}$/);
    expect(linkTag(SALT, MASTER.toUpperCase().replace("0X", "0x"))).toBe(VECTOR); // address case does not matter
    // the bot accepts it as a tag and stores exactly that value
    const rows: LinkRow[] = [], { deps } = botDeps(rows);
    const out = await handleUpdate({ update_id: 1, message: { chat: { id: 5, type: "private" }, text: linkLine(CODE, tag) } }, deps);
    expect(out[0].text).toContain("Linked");
    expect(rows[0].tag).toBe(VECTOR);
  });

  it("the line format matches the bot's parser", async () => {
    const line = linkLine(CODE, VECTOR);
    expect(line).toBe(`/link ${CODE} ${VECTOR}`);
    const rows: LinkRow[] = [], { deps, redeemed } = botDeps(rows);
    const out = await handleUpdate({ update_id: 2, message: { chat: { id: 6, type: "private" }, text: line } }, deps);
    expect(redeemed).toEqual([CODE]);
    expect(out[0].text).not.toContain("did not work");
    expect(rows).toHaveLength(1);
  });

  it("nothing is stored: no storage, no cookie, no network from the page", async () => {
    const set = vi.spyOn(Storage.prototype, "setItem");
    const fetchSpy = vi.fn(); vi.stubGlobal("fetch", fetchSpy);
    const cookie = vi.spyOn(document, "cookie", "set");
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    const getCode = vi.fn().mockResolvedValue(CODE);
    render(<LinkTelegram getCode={getCode} master={MASTER} />);
    fireEvent.click(screen.getByRole("button", { name: "Link Telegram" }));
    const el = await screen.findByTestId("link-line");
    expect(el.textContent).toMatch(new RegExp(`^/link ${CODE} [0-9a-f]{64}$`));
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy());
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(el.textContent);
    expect(getCode).toHaveBeenCalledTimes(1);
    expect(set).not.toHaveBeenCalled();
    expect(cookie).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("a new random value each time, and a bad address is refused", async () => {
    render(<LinkTelegram getCode={async () => CODE} master={MASTER} />);
    const btn = screen.getByRole("button", { name: "Link Telegram" });
    fireEvent.click(btn);
    const a = (await screen.findByTestId("link-line")).textContent;
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getByTestId("link-line").textContent).not.toBe(a));
    expect(screen.queryByRole("textbox")).toBeNull(); // no input field; works with no approval in the session
    cleanup();
    render(<LinkTelegram getCode={async () => CODE} master={null} />);
    fireEvent.click(screen.getByRole("button", { name: "Link Telegram" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByTestId("link-line")).toBeNull();
  });
});
