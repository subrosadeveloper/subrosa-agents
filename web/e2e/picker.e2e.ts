// The one "Connect wallet" picker at desktop (1440) and phone (390) widths with a fake wallet that announces itself
// by EIP-6963 only (no window.ethereum). It must be listed by name as Installed and connect on the injected path:
// no WalletConnect modal, no QR, no console error, then the one signature works.
import { expect, test } from "@playwright/test";
import { injectWallet, mockWorld, walletCalls } from "./mocks";

for (const width of [1440, 390]) {
  test.describe(`${width} px`, () => {
    test.use(width === 1440 ? { viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false } : { viewport: { width: 390, height: 844 } });
    test("an EIP-6963 wallet is listed as Installed and connects without a QR", async ({ page }) => {
      const errors: string[] = [];
      page.on("console", (m) => { if (m.type() === "error" && !/\.e2e\.test$/.test(new URL(m.location().url || "http://x").hostname)) errors.push(`${m.text()} ${m.location().url}`); });
      page.on("pageerror", (e) => errors.push(e.message));
      const relay: string[] = [];
      page.on("websocket", (ws) => relay.push(ws.url()));
      await mockWorld(page);
      await injectWallet(page, { name: "Fake Wallet", rdns: "test.e2e.fakewallet" });
      await page.goto("/connect");
      await expect(page.getByRole("button", { name: /connect/i })).toHaveCount(1);
      await page.getByRole("button", { name: "Connect wallet" }).click();
      const picker = page.getByRole("group", { name: "Choose a wallet" });
      const row = picker.getByRole("button", { name: /Fake Wallet/ });
      await expect(row).toContainText("Installed");
      await expect(row.locator("img")).toHaveAttribute("src", /^data:image\/svg\+xml/);
      await expect(picker.getByRole("button", { name: /^WalletConnect/ })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: `test-results/picker-open-${width}.png` });
      await row.click();
      await expect(picker).toHaveCount(0);
      await expect.poll(() => walletCalls(page, "eth_requestAccounts")).toBe(1);
      await page.getByRole("button", { name: "Sign the message" }).click();
      await expect(page.getByRole("button", { name: "Lock" })).toBeVisible();
      await expect.poll(() => walletCalls(page, "personal_sign")).toBe(1);
      await expect(page.locator("w3m-modal")).toHaveCount(0);
      await expect(page.locator("wui-qr-code")).toHaveCount(0);
      expect(relay).toEqual([]);
      await expect(page.getByRole("alert")).toHaveCount(0);
      expect(errors).toEqual([]);
    });
  });
}
