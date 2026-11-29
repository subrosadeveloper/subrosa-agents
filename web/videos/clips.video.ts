// The demo clips, in order, for one pass (desktop or phone; app/scripts/videos/record.sh runs one pass per project on a
// freshly reverted fork). One test wallet per pass; later clips reach their starting state off camera.
import { expect, test, type Page } from "@playwright/test";
import { Clip, sleep, type Kind } from "./director";
import { depositData, ensureVault, fundUser, newUser, predictedVault, publishStatement, USDC } from "./chain";

test.describe.configure({ mode: "serial" });

const user = newUser();
const DEPOSIT = 1_000_000_000n; // 1,000 USDC (6 decimals)
let vault = "";
const kind = (): Kind => (test.info().project.name === "phone" ? "phone" : "desktop");
const nav = (c: Clip, name: string) => c.page.getByRole("navigation", { name: "Main" }).getByRole("link", { name, exact: true });
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/**
 * Clips 02 to 05 open on camera with the same connect as clip 01's local part: the one Connect wallet picker lists the
 * test wallet as Web Wallet, Installed; it connects, the exact sign-in text is shown and one signature is made.
 */
async function connectOnCamera(c: Clip, intro: string) {
  await c.begin("/connect");
  await c.caption(intro, 1400);
  await c.click(c.page.getByRole("button", { name: "Connect wallet" }), 500);
  await c.caption("The test wallet is listed as Installed.", 400);
  await c.click(c.page.getByRole("button", { name: /^Web Wallet/ }), 200);
  await c.confirmWallet(700);
  await c.caption("Sign once. The page shows the exact text first.", 300);
  await c.scrollTo(c.page.getByLabel("Message to sign"));
  await sleep(700);
  await c.click(c.page.getByRole("button", { name: "Sign the message" }), 200);
  await c.confirmWallet(900);
  await c.offCamera(() => c.page.getByRole("button", { name: "Lock" }).waitFor());
  await c.caption(null);
}
/** The page refreshes from the chain and services every 30 s; wait for it off camera. */
async function waitFor(c: Clip, f: (p: Page) => Promise<boolean>, what: string) {
  await c.offCamera(async () => { await expect.poll(() => f(c.page), { timeout: 45_000, intervals: [500], message: what }).toBe(true); });
}

test.beforeAll(async () => { await fundUser(user.address, 5_000_000_000n); });

/** The public pre-launch build: clip 01 opens its real WalletConnect (Reown) modal there; no wallet connects, nothing is signed. */
const PUBLIC = process.env.VIDEO_PUBLIC_URL ?? "https://app.subrosa-agents.com";

test("01-connect", async ({ browser }) => {
  const c = new Clip("01-connect", kind(), user, "Connect a wallet and sign once", "On app.subrosa-agents.com (pre-launch build, no wallet connected) the Connect wallet picker opens the real WalletConnect modal; then on the local copy the test wallet is listed as Installed, connects with no QR, the exact sign-in text is shown and one free signature derives the private accounts.");
  await c.open(browser);
  await c.begin(`${PUBLIC}/`);
  await c.caption("Subrosa Agents: a private agent for tokenized stocks and RWA perps", 2600);
  await c.click(nav(c, "Connect"));
  await c.caption("This is app.subrosa-agents.com, a pre-launch build. One Connect wallet button.", 2000);
  await c.click(c.page.getByRole("button", { name: "Connect wallet" }), 400);
  await c.caption("Wallets installed in this browser are listed first. None here, so WalletConnect.", 2400);
  await c.click(c.page.getByRole("button", { name: /^WalletConnect/ }), 200);
  await c.page.locator("w3m-modal").waitFor({ state: "attached", timeout: 30_000 });
  if (!c.mobile) await c.page.locator("wui-qr-code").waitFor({ timeout: 30_000 });
  await sleep(1200);
  await c.caption(c.mobile ? "On a phone, WalletConnect lists wallet apps to open. Nothing is signed here." : "WalletConnect: scan the code with a phone wallet. Nothing is signed here.", 3800);
  await c.caption(null);
  await c.offCamera(async () => {
    await c.page.keyboard.press("Escape").catch(() => {});
    await c.goto("/connect");
  });
  await c.caption("Now a local copy of Elysium, with a test wallet installed in this browser.", 2200);
  await c.click(c.page.getByRole("button", { name: "Connect wallet" }), 900);
  await c.caption("It is listed as Installed and connects directly, no QR.", 1000);
  await c.click(c.page.getByRole("button", { name: /^Web Wallet/ }), 300);
  await c.confirmWallet();
  await c.caption("Sign one message. The page shows the exact text first.", 600);
  await c.scrollTo(c.page.getByLabel("Message to sign"));
  await sleep(1800);
  await c.click(c.page.getByRole("button", { name: "Sign the message" }), 300);
  await c.confirmWallet(2400);
  await c.caption("Your private strategy accounts are derived in this browser.", 1200);
  await c.click(nav(c, "Accounts"));
  await sleep(1800);
  await c.caption(null);
  await c.done();
});

test("02-open-and-deposit", async ({ browser }) => {
  const c = new Clip("02-open-and-deposit", kind(), user, "Open a vault and deposit", "The test wallet connects through the Connect wallet picker (Web Wallet, Installed) and signs once; account 1 shows its vault address before the vault exists; the wallet sends 1,000 test USDC there, then the relayer opens the funded vault (no gas for the user).");
  await c.open(browser);
  vault = await predictedVault(user);
  await connectOnCamera(c, "Connect the wallet with the Connect wallet picker.");
  await c.click(nav(c, "Accounts"), 200);
  await c.caption("A new account starts with no vault, but its address is already fixed.", 600);
  await c.scrollTo(c.page.getByText("Vault address to fund"));
  await sleep(1800);
  await c.click(nav(c, "Funding"));
  await c.caption("The funding guide suggests a private route. Here: the direct deposit.", 1800);
  await c.click(c.page.getByLabel("Show me the less private direct deposit"), 1200);
  await c.caption("Deposit first: the wallet sends 1,000 USDC to account 1's vault address.", 600);
  await c.txLabel(`Send 1,000 USDC to ${short(vault)}`);
  const sent = c.page.evaluate(([to, data]) => (window as unknown as { ethereum: { request: (a: unknown) => Promise<string> } }).ethereum.request({ method: "eth_sendTransaction", params: [{ to, data }] }), [USDC, depositData(vault as `0x${string}`, DEPOSIT)]);
  await c.confirmWallet(2000);
  await sent;
  await c.click(nav(c, "Accounts"), 200);
  await waitFor(c, async (p) => (await p.getByText(/1000 USDC/).count()) > 0, "deposit on the Accounts page");
  const openBtn = c.page.getByRole("button", { name: "Open with the relayer" });
  await c.scrollTo(openBtn);
  await c.caption("The deposit has arrived. Account 1 signs to open its vault; the relayer pays the gas.", 600);
  await c.click(openBtn, 400);
  await expect(c.page.getByRole("status").filter({ hasText: "The vault is open." })).toBeVisible({ timeout: 60_000 });
  await waitFor(c, async (p) => (await p.getByText("Vault address", { exact: true }).count()) > 0, "vault opened on the Accounts page");
  await c.scrollTo(c.page.getByText(/1000 USDC/));
  await c.caption("The vault is open and holds 1,000 USDC, read from the chain.", 2800);
  await c.caption(null);
  await c.done();
});

test("03-approve-agent", async ({ browser }) => {
  const c = new Clip("03-approve-agent", kind(), user, "Approve a trade-only agent key and pick a mandate", "The test wallet connects through the Connect wallet picker and signs once; account 1 approves a 30-day Hyperliquid agent key (the venue call is kept local by the demo), then saves the Weekend hedge mandate.");
  await c.open(browser);
  await connectOnCamera(c, "Connect the wallet, then approve an agent key.");
  await c.click(nav(c, "Agent keys"), 200);
  await c.caption("Agent keys are for trading, and each one expires.", 2400);
  const hl = c.page.getByRole("article").filter({ has: c.page.getByRole("heading", { name: "Hyperliquid", exact: true }) });
  await c.scrollTo(hl);
  await sleep(1600);
  await c.caption("Approve a key. It expires after 30 days.", 600);
  await c.click(hl.getByRole("button", { name: "Approve key" }), 400);
  await expect(hl.getByText(/Expiry:/)).toBeVisible({ timeout: 30_000 });
  await expect(c.page.getByRole("alert")).toHaveCount(0);
  await c.caption("Approved. The key lasts 30 days; revoke it any time from Exit.", 2600);
  await c.click(nav(c, "Mandate"));
  await c.caption("Pick a mandate: what the agent may do, within limits.", 2000);
  await c.moveTo(c.page.getByLabel("Index to hedge with"));
  await c.page.getByLabel("Index to hedge with").selectOption("NDX");
  await sleep(900);
  const save = c.page.getByRole("button", { name: /Save Weekend hedge/ });
  await c.click(save, 400);
  await expect(c.page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  await c.caption("Saved.", 2000);
  await c.caption(null);
  await c.done();
});

test("04-statement", async ({ browser }) => {
  const c = new Clip("04-statement", kind(), user, "Read a daily statement", "The test wallet connects through the Connect wallet picker and signs once; the day's statement is decrypted in the browser and its proof is checked against the root posted on chain.");
  await c.open(browser);
  const epoch = await c.offCamera(() => publishStatement(user, 1000));
  const decrypt = c.page.getByRole("button", { name: `Decrypt in browser epoch ${epoch}`, exact: true });
  await connectOnCamera(c, "Connect the wallet, then read the day's statement.");
  await c.click(nav(c, "Statements"), 200);
  await waitFor(c, async () => (await decrypt.count()) > 0, "statement listed");
  await c.caption("One statement per day, encrypted to you.", 2400);
  await c.click(decrypt, 400);
  await expect(c.page.getByText("Proof checked against the root on chain.")).toBeVisible({ timeout: 20_000 });
  await expect(c.page.getByText(/Proof: verified\./)).toBeVisible();
  await c.scrollTo(c.page.locator("pre.msg").first());
  await c.caption("Decrypted in this browser. The proof is checked against the root on chain.", 3600);
  await c.caption(null);
  await c.done();
});

test("05-brake-and-exit", async ({ browser }) => {
  const c = new Clip("05-brake-and-exit", kind(), user, "Brake and exit", "The test wallet connects through the Connect wallet picker and signs once; one button: the vault pays everything back to the wallet, the agent is told to close positions only, venues are checked.");
  await c.open(browser);
  await c.offCamera(() => ensureVault(user, DEPOSIT));
  await connectOnCamera(c, "Connect the wallet, then exit.");
  await c.click(nav(c, "Accounts"), 200);
  await waitFor(c, async (p) => (await p.getByText(/1000 USDC/).count()) > 0, "balance before exit");
  await c.caption("1,000 USDC in the vault. Time to leave.", 2000);
  await c.click(c.page.getByRole("link", { name: "Exit and revoke" }).first());
  await c.caption("Exit works in every state.", 1800);
  await c.type(c.page.getByLabel("Send everything to this address"), user.address);
  await c.caption("Check every character of the address.", 1400);
  await c.click(c.page.getByLabel("This is my address, and I checked it."), 600);
  await c.caption("Withdraw everything. The agent is braked to close positions only.", 600);
  await c.click(c.page.getByRole("button", { name: "Withdraw everything and revoke" }), 400);
  const prog = c.page.getByRole("region", { name: "Progress" }).or(c.page.locator("section[aria-labelledby=prog]"));
  await expect(prog.getByText(/Ask the agent to close positions only \(account 1\): done/)).toBeVisible({ timeout: 60_000 });
  await c.scrollTo(prog);
  await c.caption("Vault withdrawn, brake on, nothing left on the venue.", 3200);
  await c.click(nav(c, "Accounts"), 200);
  await waitFor(c, async (p) => (await p.getByText(/1000 USDC/).count()) === 0, "vault empty");
  await c.caption("The vault is empty. The funds are back in the wallet.", 2600);
  await c.caption(null);
  await c.done();
});
