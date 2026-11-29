// Demo video director: one Clip per recording. It opens a real browser context on the production build (desktop
// 1920x1080, or a true phone: 390 CSS px at 3x with touch), injects the test wallet and its confirm sheet, shows
// captions and a cursor, and writes cut markers for convert.py.
import type { Browser, BrowserContext, CDPSession, Locator, Page } from "@playwright/test";
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createWalletClient, http, type Hex } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { CHAIN, RPC } from "./chain";

export const OUT = process.env.VIDEO_RAW_DIR ?? "";
if (!OUT) throw new Error("VIDEO_RAW_DIR is not set (run app/scripts/videos/record.sh)");
mkdirSync(OUT, { recursive: true });
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));


const INIT = String.raw`
(() => {
  const mobile = !!window.__videoMobile;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  let layer;
  const root = () => {
    if (layer && layer.isConnected) return layer;
    layer = document.createElement("div"); layer.id = "vw-layer";
    document.documentElement.appendChild(layer);
    return layer;
  };
  function sheet(title, sub, body) {
    return new Promise((resolve) => {
      const w = document.createElement("div");
      w.id = "vw-sheet";
      w.innerHTML = '<div class="vw-head">Wallet</div><div class="vw-title">' + esc(title) + '</div><div class="vw-sub">' + esc(sub) + '</div>' +
        (body ? '<pre class="vw-body">' + esc(body) + '</pre>' : '') +
        '<div class="vw-row"><button class="vw-btn vw-no" type="button">Reject</button><button class="vw-btn vw-ok" type="button">Confirm</button></div>';
      root().appendChild(w);
      w.querySelector(".vw-ok").addEventListener("click", () => { w.classList.add("vw-out"); setTimeout(() => w.remove(), 220); resolve(true); });
      w.querySelector(".vw-no").addEventListener("click", () => { w.remove(); resolve(false); });
    });
  }
  const hexText = (h) => { try { return new TextDecoder().decode(new Uint8Array(h.slice(2).match(/../g).map((x) => parseInt(x, 16)))); } catch { return h; } };
  // the test wallet exists only on the local recording build; on the public domain no wallet is injected at all
  const local = location.hostname === "127.0.0.1" || location.hostname === "localhost";
  let granted = false;
  const wallet = {
    isDemoWallet: true,
    async request({ method, params }) {
      let ok = true;
      if (method === "eth_accounts" && !granted) return [];
      if (method === "eth_requestAccounts" && !granted) ok = await sheet("Connect to this site", location.host + " can see your address and ask for signatures.", "");
      if (method === "personal_sign") ok = await sheet("Signature request", "Signing costs nothing and sends nothing.", hexText(params[0]));
      if (method === "eth_sendTransaction") ok = await sheet("Confirm transaction", (window.__videoTxLabel || "Contract call") + " · local fork, test funds", "");
      if (!ok) { const e = new Error("User rejected the request."); e.code = 4001; throw e; }
      const r = JSON.parse(await window.__videoWallet(JSON.stringify({ method, params: params || [] })));
      if (r.error) { const e = new Error(r.error.message); e.code = r.error.code || -32603; throw e; }
      if (method === "eth_requestAccounts") granted = true;
      return r.result;
    },
    on() { return wallet; }, removeListener() { return wallet; },
  };
  if (local) {
    // announced over EIP-6963 as "Web Wallet" (never another wallet's name), so the picker lists it as Installed
    window.ethereum = wallet;
    const icon = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#1d1a1f"/><path d="M8 11h16v11H8z" fill="none" stroke="#fff" stroke-width="2"/><circle cx="20" cy="16.5" r="1.6" fill="#fff"/></svg>');
    const info = Object.freeze({ uuid: "6b1e5c1e-0d7a-4c55-9a3e-0de5a0000001", name: "Web Wallet", icon, rdns: "local.demo.webwallet" });
    const announce = () => dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info, provider: wallet }) }));
    addEventListener("eip6963:requestProvider", announce);
    announce();
  }
  window.__videoCaption = (text) => {
    let c = document.getElementById("vw-cap");
    if (!text) { if (c) c.classList.add("vw-hide"); return; }
    if (!c) { c = document.createElement("div"); c.id = "vw-cap"; root().appendChild(c); }
    c.textContent = text; c.classList.remove("vw-hide");
  };
  window.__videoTap = (x, y) => {
    const d = document.createElement("div"); d.className = "vw-tap"; d.style.left = x + "px"; d.style.top = y + "px";
    root().appendChild(d); setTimeout(() => d.remove(), 450);
  };
  const css = document.createElement("style");
  css.textContent = [
    "#vw-layer{position:fixed;inset:0;pointer-events:none;z-index:2147483600;font-family:system-ui,-apple-system,sans-serif}",
    "#vw-layer>*{pointer-events:auto}",
    "#vw-tag{position:fixed;left:14px;bottom:10px;background:rgba(29,26,31,.82);color:#fff;font:600 13px/1 system-ui;padding:7px 10px;border-radius:6px;pointer-events:none}",
    "#vw-cap{position:fixed;left:50%;transform:translateX(-50%);bottom:44px;max-width:min(1100px,88vw);background:#1d1a1f;color:#fff;font:600 26px/1.3 system-ui;padding:14px 22px;border-radius:10px;text-align:center;transition:opacity .25s;pointer-events:none}",
    "#vw-cap.vw-hide{opacity:0}",
    "#vw-sheet{position:fixed;top:24px;right:28px;width:440px;background:#fff;color:#1d1a1f;border:1px solid #d9d4d0;border-radius:14px;box-shadow:0 18px 50px rgba(0,0,0,.28);padding:20px 22px;animation:vwin .22s ease-out}",
    "#vw-sheet.vw-out{animation:vwout .22s ease-in forwards}",
    "@keyframes vwin{from{transform:translateY(-10px);opacity:0}to{transform:none;opacity:1}}",
    "@keyframes vwout{to{transform:translateY(-10px);opacity:0}}",
    ".vw-head{font:600 13px system-ui;letter-spacing:.08em;text-transform:uppercase;color:#5b5560}",
    ".vw-title{font:700 23px system-ui;margin:6px 0 4px}",
    ".vw-sub{color:#5b5560;font-size:15px;margin-bottom:12px}",
    ".vw-body{white-space:pre-wrap;font:13px/1.45 ui-monospace,Menlo,monospace;background:#f4f1ee;border-radius:8px;padding:10px 12px;margin:0 0 14px;max-height:180px;overflow:auto}",
    ".vw-row{display:flex;gap:10px}",
    ".vw-btn{flex:1;padding:12px 0;border-radius:10px;border:1px solid #1d1a1f;font:700 16px system-ui;background:#fff;color:#1d1a1f;cursor:pointer}",
    ".vw-ok{background:#1d1a1f;color:#fff}",
    "#vw-cursor{position:fixed;left:0;top:0;width:26px;height:26px;pointer-events:none;transform:translate(-4px,-3px)}",
    ".vw-tap{position:fixed;width:40px;height:40px;margin:-20px 0 0 -20px;border-radius:50%;background:rgba(29,26,31,.25);border:2px solid rgba(255,255,255,.9);pointer-events:none;animation:vwtap .45s ease-out forwards}",
    "@keyframes vwtap{from{transform:scale(.6);opacity:1}to{transform:scale(1.1);opacity:0}}",
    "html.vw-m #vw-cap{bottom:40px;font-size:15px;padding:9px 12px;max-width:92vw;width:max-content}",
    "html.vw-m #vw-tag{bottom:8px;left:8px;font-size:10px;padding:5px 7px}",
    "html.vw-m #vw-sheet{top:auto;bottom:0;left:0;right:0;width:auto;border-radius:16px 16px 0 0;padding:18px 18px 26px;animation:vwup .25s ease-out}",
    "html.vw-m .vw-title{font-size:20px}",
    "@keyframes vwup{from{transform:translateY(40px);opacity:0}to{transform:none;opacity:1}}",
    "html.vw-d{zoom:1.35}",
  ].join("\n");
  const boot = () => {
    document.head.appendChild(css);
    document.documentElement.classList.add(mobile ? "vw-m" : "vw-d");
    const t = document.createElement("div"); t.id = "vw-tag"; t.textContent = local ? "Demo: local copy of Elysium, test wallet, no real funds" : "app.subrosa-agents.com, pre-launch build: no wallet connected, nothing signed"; root().appendChild(t);
    if (!mobile) {
      const c = document.createElement("div"); c.id = "vw-cursor";
      c.innerHTML = '<svg viewBox="0 0 24 24" width="26" height="26"><path d="M3 2l7 19 2.6-7.4L20 11z" fill="#1d1a1f" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
      root().appendChild(c);
      addEventListener("mousemove", (e) => { c.style.left = e.clientX + "px"; c.style.top = e.clientY + "px"; }, true);
    }
  };
  if (document.head) boot(); else addEventListener("DOMContentLoaded", boot);
})();
`;

export type Kind = "desktop" | "phone";
interface Marks { kind: Kind; video?: string; frames?: string; start: number; end: number; cuts: [number, number][]; title: string; shows: string }

export class Clip {
  page!: Page;
  ctx!: BrowserContext;
  private t0 = 0;
  private marks: Marks;
  private cutAt: number | null = null;
  private frames: { t: number; file: string }[] = [];
  private frameDir = "";
  private cdp?: CDPSession;
  private pos = { x: 960, y: 540 };
  constructor(readonly name: string, readonly kind: Kind, readonly user: PrivateKeyAccount, title: string, shows: string) {
    this.marks = { kind, start: 0, end: 0, cuts: [], title, shows };
  }
  get mobile() { return this.kind === "phone"; }
  private now() { return (Date.now() - this.t0) / 1000; }

  async open(browser: Browser) {
    this.ctx = await browser.newContext(this.mobile
      ? { viewport: { width: 390, height: 693 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
          userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" }
      : { viewport: { width: 1920, height: 1080 }, recordVideo: { dir: OUT, size: { width: 1920, height: 1080 } } });
    const wc = createWalletClient({ account: this.user, chain: CHAIN, transport: http(RPC) });
    await this.ctx.exposeBinding("__videoWallet", async (_s, json: string) => {
      const { method, params } = JSON.parse(json) as { method: string; params: unknown[] };
      try {
        if (method === "eth_requestAccounts" || method === "eth_accounts") return JSON.stringify({ result: [this.user.address] });
        if (method === "eth_chainId") return JSON.stringify({ result: "0x7a69" });
        if (method === "wallet_switchEthereumChain") return JSON.stringify({ result: null });
        if (method === "personal_sign") return JSON.stringify({ result: await this.user.signMessage({ message: { raw: params[0] as Hex } }) });
        if (method === "eth_sendTransaction") {
          const tx = params[0] as { to: Hex; data?: Hex; value?: Hex };
          return JSON.stringify({ result: await wc.sendTransaction({ to: tx.to, data: tx.data, value: tx.value ? BigInt(tx.value) : 0n }) });
        }
        return JSON.stringify({ error: { message: `unsupported ${method}`, code: 4200 } });
      } catch (e) { return JSON.stringify({ error: { message: (e as Error).message.split("\n")[0] } }); }
    });
    if (this.mobile) await this.ctx.addInitScript(() => Object.assign(window, { __videoMobile: true }));
    await this.ctx.addInitScript(INIT);
    this.t0 = Date.now();
    this.page = await this.ctx.newPage();
    if (this.mobile) {
      this.frameDir = join(OUT, `${this.name}-phone`);
      rmSync(this.frameDir, { recursive: true, force: true });
      mkdirSync(this.frameDir, { recursive: true });
      this.cdp = await this.ctx.newCDPSession(this.page);
      let n = 0;
      this.cdp.on("Page.screencastFrame", (f: { data: string; sessionId: number }) => {
        const file = join(this.frameDir, `${String(n++).padStart(6, "0")}.jpg`);
        writeFileSync(file, Buffer.from(f.data, "base64"));
        this.frames.push({ t: Date.now() - this.t0, file });
        void this.cdp?.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
      });
      await this.cdp.send("Page.startScreencast", { format: "jpeg", quality: 90, maxWidth: 1170, maxHeight: 2079, everyNthFrame: 1 });
    }
  }

  /** Marks the first frame of the finished clip (everything before it is setup). */
  async begin(path?: string) {
    if (path) await this.goto(path);
    if (!this.mobile) await this.page.mouse.move(this.pos.x, this.pos.y);
    await sleep(700);
    this.marks.start = this.now();
  }

  async goto(path: string) {
    await this.page.goto(path);
    await this.page.locator("h1").first().waitFor();
    await sleep(400);
  }

  async caption(text: string | null, holdMs = 0) {
    await this.page.evaluate((t) => (window as unknown as { __videoCaption: (t: string | null) => void }).__videoCaption(t), text);
    if (holdMs) await sleep(holdMs);
  }

  /** Script-side work whose duration is cut from the finished clip. */
  async offCamera<T>(f: () => Promise<T>): Promise<T> {
    const a = this.now();
    try { return await f(); } finally { this.marks.cuts.push([a, this.now()]); }
  }

  async scrollTo(l: Locator) {
    await l.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "smooth" }));
    await sleep(650);
  }

  async moveTo(l: Locator) {
    await this.scrollTo(l);
    if (this.mobile) return;
    const b = (await l.boundingBox())!;
    const x = b.x + b.width / 2, y = b.y + b.height / 2;
    const steps = Math.max(10, Math.round(Math.hypot(x - this.pos.x, y - this.pos.y) / 16));
    for (let i = 1; i <= steps; i++) {
      const k = 1 - (1 - i / steps) ** 3;
      await this.page.mouse.move(this.pos.x + (x - this.pos.x) * k, this.pos.y + (y - this.pos.y) * k);
      await sleep(12);
    }
    this.pos = { x, y };
  }

  async click(l: Locator, after = 700) {
    await this.moveTo(l);
    await sleep(250);
    if (this.mobile) {
      const b = (await l.boundingBox())!;
      await this.page.evaluate(([x, y]) => (window as unknown as { __videoTap: (x: number, y: number) => void }).__videoTap(x, y), [b.x + b.width / 2, b.y + b.height / 2]);
      await l.tap();
    } else await l.click();
    await sleep(after);
  }

  async type(l: Locator, text: string) {
    await this.click(l, 200);
    await l.pressSequentially(text, { delay: 28 });
    await sleep(400);
  }

  /** Waits for the wallet sheet, lets it be read, then confirms it. */
  async confirmWallet(readMs = 1600) {
    const ok = this.page.locator("#vw-sheet:not(.vw-out) .vw-ok");
    await ok.waitFor({ timeout: 30_000 });
    await sleep(readMs);
    await this.click(ok, 500);
  }

  async txLabel(text: string) { await this.page.evaluate((t) => Object.assign(window, { __videoTxLabel: t }), text); }

  async done() {
    await sleep(900);
    this.marks.end = this.now();
    if (this.cdp) { await this.cdp.send("Page.stopScreencast").catch(() => {}); writeFileSync(join(this.frameDir, "frames.json"), JSON.stringify(this.frames)); this.marks.frames = this.frameDir; }
    const v = this.page.video();
    await this.ctx.close();
    if (v) this.marks.video = await v.path();
    const f = join(OUT, "markers.json");
    const all = existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : {};
    all[`${this.name}-${this.kind}`] = this.marks;
    writeFileSync(f, JSON.stringify(all, null, 2));
  }
}
