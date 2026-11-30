// Reflow regressions can clip a single column even when the document has no scrollbar.
import { expect, test, type Page } from "@playwright/test";
import { pageMeta, routes } from "../src/components/workspaceRoutes";
import { DEST, injectWallet, mockWorld } from "./mocks";

const viewports = [
  [280, 653], [320, 568], [360, 800], [375, 667], [390, 844], [412, 915], [430, 932],
  [568, 320], [667, 375], [760, 900], [761, 900], [768, 1024], [820, 1180], [844, 390],
  [1024, 768], [1050, 800], [1051, 660], [1280, 720], [1440, 900], [1920, 1080],
  [2560, 1440], [3440, 1440], [3840, 2160],
];

async function layoutIssues(page: Page, textPercent: number) {
  return page.evaluate(async (percent) => {
    document.documentElement.style.fontSize = percent === 100 ? "" : percent + "%";
    await document.fonts.ready;
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    const issues = new Set<string>();
    const viewport = document.documentElement.clientWidth;
    const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
    const rail = rect(".gw-rail");
    const active = rect('.gw-rail [aria-current="page"]');
    if (active.left < rail.left - 1 || active.right > rail.right + 1 ||
        active.top < rail.top - 1 || active.bottom > rail.bottom + 1) issues.add("active page label clipped");
    const brand = rect(".gw-brand strong");
    const toolbar = rect(".gw-toolbar");
    const range = document.createRange();
    range.selectNodeContents(document.querySelector(".gw-brand strong")!);
    if (range.getClientRects().length !== 1 || brand.right > viewport) issues.add("brand wraps or clips");
    if (percent === 100 && viewport >= 320 && brand.bottom < toolbar.top) issues.add("toolbar dropped below the brand");
    if (brand.right > toolbar.left && brand.bottom > toolbar.top && brand.top < toolbar.bottom) issues.add("brand overlaps toolbar");
    if (document.documentElement.scrollWidth > viewport + 1) issues.add("document overflow");

    for (const area of document.querySelectorAll("header, main, dialog[open], .gw-material")) {
      const walker = document.createTreeWalker(area, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const el = node.parentElement;
        if (!el || !node.textContent?.trim() || el.closest("svg,select,style,script")) continue;
        range.selectNodeContents(node);
        const card = el.closest("section, article, .card, .gw-panel, .gw-material, dialog, header") ?? area;
        const bounds = card.getBoundingClientRect();
        for (const line of range.getClientRects()) {
          if (line.width && (line.left < Math.max(0, bounds.left) - 2 || line.right > Math.min(viewport, bounds.right) + 2)) {
            issues.add("Text outside its panel: " + node.textContent.trim().slice(0, 48));
          }
        }
      }
      for (const el of area.querySelectorAll("button, input, select, textarea, pre")) {
        const box = el.getBoundingClientRect();
        if (box.width && (box.right > viewport + 1 || box.left < -1)) issues.add("Control outside viewport: " + el.tagName);
      }
    }
    return [...issues];
  }, textPercent);
}

test("all workspace pages keep the brand, panel text and controls in bounds", async ({ page }) => {
  test.setTimeout(180_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await injectWallet(page);
  await mockWorld(page);
  await page.route("**/v1/epochs/latest", route => route.fulfill({
    headers: { "access-control-allow-origin": "*" }, json: { epoch: 412 },
  }));
  await page.goto("/connect");
  await page.getByRole("button", { name: "Connect wallet" }).click();
  await page.getByRole("button", { name: /Browser wallet.*Installed/ }).click();
  await page.getByRole("button", { name: "Sign the message" }).click();
  await expect(page.getByRole("button", { name: "Lock" })).toBeVisible();

  const problems: string[] = [];
  for (const route of routes) {
    await page.getByRole("navigation", { name: "Workspace pages" }).getByRole("link", { name: route.label, exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(pageMeta[route.to].title);
    if (route.to === "/accounts") await expect(page.locator(".addr").first()).toBeVisible();
    if (route.to === "/statements") await page.getByRole("button", { name: /Decrypt in browser/ }).first().click();
    if (route.to === "/connect") await page.getByRole("button", { name: "Connect wallet" }).click();
    if (route.to === "/exit") await page.getByLabel("Send everything to this address").fill(DEST);
    for (const [width, height] of viewports) {
      await page.setViewportSize({ width, height });
      const scales = [320, 390, 768, 1280].includes(width) ? [100, 200] : [100];
      for (const scale of scales) {
        const issues = await layoutIssues(page, scale);
        if (issues.length) problems.push(route.to + " " + width + "px at " + scale + "%: " + issues.join(", "));
      }
    }
  }
  expect(problems).toEqual([]);
});


test("the glass panel fits below the header after wrapping or rotation", async ({ page }) => {
  await mockWorld(page);
  await page.goto("/exit");
  for (const [width, height] of [[280, 653], [320, 568], [390, 844], [667, 375], [844, 390]]) {
    await page.setViewportSize({ width, height });
    for (const scale of [100, 200]) {
      await page.evaluate(value => { document.documentElement.style.fontSize = value + "%"; }, scale);
      const trigger = page.getByRole("button", { name: "Adjust glass" });
      await trigger.click();
      const panel = page.getByRole("complementary", { name: "Glass appearance" });
      const bounds = (await panel.boundingBox())!;
      expect(bounds.y).toBeGreaterThanOrEqual(0);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(height + 1);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width + 1);
      await panel.getByRole("button", { name: "Reset appearance" }).click();
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
    }
  }
});
