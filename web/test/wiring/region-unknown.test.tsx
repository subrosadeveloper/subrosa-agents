// RC17 (r1-statements_bot_region-01, web part): an unknown region is closed for new risk. Only an explicit
// {allowed: true} from the region service opens Agents, Mandate and Fund. The exit never reads the region at all.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LiveProvider } from "../../src/wiring/live";
import { clear } from "../../src/wiring/session";
import { setWallet } from "../../src/wiring/wallet";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); clear(); setWallet(null); });

// The relayer health check always fails here, so "down" on screen means the first refresh has finished.
async function regionShown(region: (() => Response | Promise<Response>) | null): Promise<string> {
  vi.stubEnv("VITE_RELAYER_URL", "http://relayer.test");
  vi.stubEnv("VITE_REGION_URL", region ? "http://region.test" : "");
  vi.spyOn(globalThis, "fetch").mockImplementation(async (u) => {
    if (String(u).includes("region.test") && region) return region();
    throw new Error("down");
  });
  render(<LiveProvider render={(s) => <p data-testid="s">{`${s.region}|${s.relayer}`}</p>} />);
  await waitFor(() => expect(screen.getByTestId("s").textContent).toMatch(/\|down$/));
  return screen.getByTestId("s").textContent!.split("|")[0];
}
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

describe("RC17 web region.unknown-is-closed", () => {
  it("no region URL configured: closed for new risk", async () => { expect(await regionShown(null)).toBe("closed"); });
  it("region service unreachable: closed", async () => { expect(await regionShown(() => { throw new Error("down"); })).toBe("closed"); });
  it("region service errors: closed", async () => { expect(await regionShown(() => json({ allowed: true }, 500))).toBe("closed"); });
  it("a malformed answer: closed", async () => { expect(await regionShown(() => json({ allowed: "yes" }))).toBe("closed"); });
  it("an explicit allowed:false: closed", async () => { expect(await regionShown(() => json({ allowed: false }))).toBe("closed"); });
  it("only an explicit allowed:true opens", async () => { expect(await regionShown(() => json({ allowed: true }))).toBe("open"); });
});
