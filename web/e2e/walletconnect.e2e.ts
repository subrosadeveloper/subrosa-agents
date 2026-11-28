// WalletConnect on /connect at desktop (1440) and phone (390) widths, with a made-up project id. Nothing leaves the
// machine: the WalletConnect relay websocket and the Reown API are answered here, every app service by mockWorld.
// No real wallet: the test checks that the modal opens with a pairing QR and that the page logs no error.
import { expect, test, type Page } from "@playwright/test";
import { mockWorld } from "./mocks";

const LOCAL = (u: URL) => u.hostname === "127.0.0.1";

async function mockWalletConnect(page: Page) {
  const unexpected: string[] = [];
  // the relay: a minimal JSON-RPC peer that accepts every subscribe and publish
  await page.routeWebSocket(/relay\.walletconnect\.(org|com)/, (ws) => {
    ws.onMessage((raw) => {
      const m = JSON.parse(String(raw)) as { id: number; method: string; params?: { topics?: string[] } };
      const sub = () => "ab".repeat(32);
      const result =
        m.method.endsWith("_batchSubscribe") ? (m.params?.topics ?? []).map(sub)
        : m.method.endsWith("_subscribe") ? sub()
        : m.method.endsWith("_batchFetchMessages") ? { messages: [], hasMore: false }
        : true;
      ws.send(JSON.stringify({ id: m.id, jsonrpc: "2.0", result }));
    });
  });
  await page.route((u) => !LOCAL(u) && /(^|\.)(web3modal\.org|reown\.com|walletconnect\.(org|com))$/.test(u.hostname), (r) => {
    const u = new URL(r.request().url());
    const json = (b: unknown) => r.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(b) });
    if (u.hostname === "fonts.reown.com") return r.fulfill({ status: 200, contentType: "font/woff2", headers: { "access-control-allow-origin": "*" }, body: "" });
    if (u.pathname.endsWith("/project-limits")) return json({ planLimits: { tier: "starter", isAboveRpcLimit: false, isAboveMauLimit: false } });
    if (u.pathname.endsWith("/getAnalyticsConfig")) return json({ isAnalyticsEnabled: false });
    if (u.pathname.endsWith("/getWallets")) return json({ count: 0, data: [] });
    unexpected.push(u.hostname + u.pathname);
    return json({});
  });
  return unexpected;
}

for (const width of [1440, 390]) {
  test.describe(`${width} px`, () => {
    test.use(width === 1440 ? { viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false } : { viewport: { width: 390, height: 844 } });
    test("the WalletConnect row opens the modal with no console error", async ({ page }) => {
      const errors: string[] = [];
      // the app's own services are answered by mockWorld (statements has none yet: a 404 the app expects); any other error fails
      page.on("console", (m) => { if (m.type() === "error" && !/\.e2e\.test$/.test(new URL(m.location().url || "http://x").hostname)) errors.push(`${m.text()} ${m.location().url}`); });
      page.on("pageerror", (e) => errors.push(e.message));
      await mockWorld(page);
      const unexpected = await mockWalletConnect(page);
      await page.goto("/connect");
      await page.getByRole("button", { name: "Connect wallet" }).click();
      await page.getByRole("button", { name: /^WalletConnect/ }).click();
      await expect(page.locator("w3m-modal")).toBeAttached({ timeout: 30_000 });
      await expect(page.locator("w3m-router")).toBeVisible({ timeout: 30_000 });
      // desktop shows the pairing QR; a phone shows the wallet list (it opens the wallet app instead of a QR)
      if (width === 1440) await expect(page.locator("wui-qr-code")).toBeVisible({ timeout: 30_000 });
      else await expect(page.locator("w3m-all-wallets-view")).toBeVisible({ timeout: 30_000 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await expect(page.getByRole("alert")).toHaveCount(0);
      await page.waitForTimeout(1000);
      console.log("unmocked Reown paths:", unexpected.join(", ") || "none");
      expect(errors).toEqual([]);
    });
  });
}
