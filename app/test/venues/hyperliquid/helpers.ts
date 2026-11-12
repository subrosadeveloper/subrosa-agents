import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Signer } from "../../../src/venues/types";

export const FIX = new URL("../../fixtures/hl/", import.meta.url);
export const fixture = async (name: string): Promise<any> => (await Bun.file(new URL(name, FIX)).json()).data ?? (await Bun.file(new URL(name, FIX)).json());

/** In-test signer around a freshly generated key (never printed, never written). */
export function freshSigner(): Signer & { signed: unknown[] } {
  const acct = privateKeyToAccount(generatePrivateKey());
  const signed: unknown[] = [];
  return { address: acct.address, signed, signTypedData: async (td: any) => { signed.push(td); return acct.signTypedData(td); } };
}

export interface Call { url: string; body: any }
/** Mock fetch answering /info from recorded testnet fixtures and /exchange with a canned or custom reply. */
export async function mockVenue(over: { exchange?: (body: any) => any; info?: (body: any) => any } = {}) {
  const calls: Call[] = [];
  const fx = {
    perpDexs: await fixture("perpDexs.json"), meta: await fixture("meta-xyz.json"), mids: await fixture("allMids-xyz.json"),
    ch: await fixture("clearinghouseState-xyz.json"), oo: await fixture("openOrders-xyz.json"), fills: await fixture("userFills-mixed.json"),
  };
  const f = (async (url: string, init: any) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    let out: any;
    if (url.endsWith("/info")) {
      out = over.info?.(body);
      if (out === undefined) {
        switch (body.type) {
          case "perpDexs": out = fx.perpDexs; break;
          case "meta": out = fx.meta; break;
          case "allMids": out = fx.mids; break;
          case "clearinghouseState": out = fx.ch; break;
          case "openOrders": out = fx.oo; break;
          case "userFillsByTime": out = fx.fills; break;
          default: out = null;
        }
      }
    } else {
      out = over.exchange?.(body) ?? { status: "ok", response: { type: body.action.type, data: { statuses: body.action.type === "order" ? [{ resting: { oid: 42 } }] : ["success"] } } };
    }
    if (out instanceof Response) return out;
    return new Response(JSON.stringify(out), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetch: f, calls, fx };
}

export const MASTER = "0x1111111111111111111111111111111111111111" as const;
export const CLOID = "0x0123456789abcdef0123456789abcdef" as const;
