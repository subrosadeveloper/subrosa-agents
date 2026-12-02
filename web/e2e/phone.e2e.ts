// Phone (390 px) end to end against `vite build` + `vite preview`, with every service and the chain RPC mocked.
import { expect, test, type Page } from "@playwright/test";
import { DEST, injectWallet, mockWorld, walletAccount, walletCalls } from "./mocks";

async function connectAndDerive(page: Page) {
  await page.goto("/connect");
  await page.getByRole("button", { name: "Connect wallet" }).click();
  await page.getByRole("button", { name: /Browser wallet.*Installed/ }).click();
  await page.getByRole("button", { name: "Sign the message" }).click();
  await expect(page.getByRole("button", { name: "Lock" })).toBeVisible();
  await expect.poll(() => walletCalls(page, "personal_sign")).toBe(1);
}
const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test.beforeEach(async ({ page }) => { await injectWallet(page); });

test("connect with an injected wallet and derive once", async ({ page }) => {
  const world = await mockWorld(page);
  await connectAndDerive(page);
  expect(await noSideScroll(page)).toBe(true);
  // moving between pages (client side) never asks the wallet again
  await page.getByRole("link", { name: "Mandate" }).click();
  await page.getByRole("link", { name: "Agent keys" }).click();
  expect(await walletCalls(page, "personal_sign")).toBe(1);
  // the wallet address is never sent to any service
  const all = world.seen.map((s) => s.url + s.body).join("\n").toLowerCase();
  expect(all).not.toContain(walletAccount.address.toLowerCase().slice(2));
  // nothing secret is persisted
  const stored = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage), document.cookie]));
  expect(stored.toLowerCase()).not.toContain(walletAccount.address.toLowerCase().slice(2));
});

test("pick a template and save it", async ({ page }) => {
  const world = await mockWorld(page);
  await connectAndDerive(page);
  await page.getByRole("link", { name: "Mandate" }).click();
  await page.getByLabel("Index to hedge with").selectOption("NDX");
  await expect(page.locator("#hedge-venue")).toHaveText("Venue: Hyperliquid (trade.xyz)");
  await page.getByRole("button", { name: /Save Weekend hedge/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  const post = world.seen.find((s) => s.url.endsWith("/mandate"))!;
  // D79 + GATE2-M1: the unlocked page sends the subscription secret (never the public tag); the enclave computes the
  // tag and reads the plan paid on chain for it
  const body = JSON.parse(post.body);
  expect(body.subSecret).toMatch(/^0x[0-9a-f]{64}$/);
  expect("subTag" in body).toBe(false);
  delete body.subSecret;
  expect(body).toEqual({ template: "weekend-hedge", params: { hedgeRatio: 0.5, index: "NDX", venue: "hl-tradexyz" } });
  // the page learned the epoch from one 401 stale_ts and sent the call again; the mandate was posted once after that
  expect(world.seen.filter((s) => s.url.endsWith("/mandate")).length).toBeLessThanOrEqual(2);
  expect(await noSideScroll(page)).toBe(true);
});

async function runExit(page: Page) {
  await page.getByRole("link", { name: "Exit and revoke" }).click();
  await page.getByLabel("Send everything to this address").fill(DEST);
  await expect(page.getByLabel("Destination address")).toHaveText(DEST);
  await expect(page.getByRole("button", { name: /Withdraw everything/ })).toBeDisabled();
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: /Withdraw everything/ }).click();
}

test("exit to a confirmed destination through the relayer", async ({ page }) => {
  const world = await mockWorld(page);
  await connectAndDerive(page);
  await runExit(page);
  await expect(page.getByText(/Stop the agent on vault .*: done/)).toBeVisible();
  await expect(page.getByText(/Withdraw USDC from vault .*: done/)).toBeVisible();
  const posts = world.seen.filter((s) => s.url.endsWith("/v1/relay") && s.method === "POST").map((s) => JSON.parse(s.body));
  expect(posts.map((p) => p.kind)).toEqual(["revoke", "withdraw"]);
  expect(posts[1].args.to.toLowerCase()).toBe(DEST);
  expect(JSON.stringify(posts).toLowerCase()).not.toContain(walletAccount.address.toLowerCase().slice(2));
  expect(await noSideScroll(page)).toBe(true);
});

test("exit shows the sign again message when the relayer says resign_needed", async ({ page }) => {
  await mockWorld(page, { relayFail: { 0: { status: 409, code: "resign_needed" } } });
  await connectAndDerive(page);
  await runExit(page);
  await expect(page.getByText(/Stop the agent on vault .*did not go through\. sign again; your earlier action did not go through/)).toBeVisible();
  // the later step is still tried
  await expect(page.getByText(/Withdraw USDC from vault .*: done/)).toBeVisible();
});

test("exit works with the enclave down", async ({ page }) => {
  const world = await mockWorld(page, { down: ["enclave", "statements", "hl"] });
  await connectAndDerive(page);
  await runExit(page);
  await expect(page.getByText(/Stop the agent on vault .*: done/)).toBeVisible();
  await expect(page.getByText(/Withdraw USDC from vault .*: done/)).toBeVisible();
  await expect(page.getByText(/close positions only.*not needed/).first()).toBeVisible();
  expect(world.seen.some((s) => s.url.includes("enclave.e2e.test"))).toBe(true); // it tried, and the exit did not wait
});

test("D67 connect shows no region notice, and connect, derive and exit complete", async ({ page }) => {
  const world = await mockWorld(page);
  await page.goto("/connect");
  await expect(page.getByText(/region/i)).toHaveCount(0);
  await connectAndDerive(page);
  await runExit(page);
  await expect(page.getByText(/Stop the agent on vault .*: done/)).toBeVisible();
  await expect(page.getByText(/Withdraw USDC from vault .*: done/)).toBeVisible();
  const posts = world.seen.filter((s) => s.url.endsWith("/v1/relay") && s.method === "POST").map((s) => JSON.parse(s.body));
  expect(posts.map((p) => p.kind)).toEqual(["revoke", "withdraw"]);
});
