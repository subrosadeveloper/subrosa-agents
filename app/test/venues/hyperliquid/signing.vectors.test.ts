// R3: signing matches hyperliquid-python-sdk vectors byte for byte (L1 actions and approveAgent).
import { describe, expect, test } from "bun:test";
import { encode } from "@msgpack/msgpack";
import { privateKeyToAccount } from "viem/accounts";
import { actionHash, signL1Action, splitSig, l1TypedData } from "../../../src/venues/hyperliquid/signing";
import { approveAgent } from "../../../../sdk/src/venues/hyperliquid";
import { fixture } from "./helpers";

// Public test key from hyperliquid-python-sdk tests/signing_test.py; holds nothing.
const KEY = "0x0123456789012345678901234567890123456789012345678901234567890123"; // test-key
const acct = privateKeyToAccount(KEY);
const raw = { address: acct.address, signTypedData: (td: any) => acct.signTypedData(td) };
const strip = (h: string) => h.replace(/^0x/, "").padStart(64, "0");

describe("R3 L1 signing vectors", async () => {
  const v = await fixture("vectors.json");
  test("vector signer address matches", () => expect(acct.address).toBe(v.signerAddress));
  for (const x of v.l1) {
    test(`${x.name} ${x.mainnet ? "mainnet" : "testnet"}: msgpack, hash, signature`, async () => {
      expect(Buffer.from(encode(x.action)).toString("hex")).toBe(x.msgpack);
      const h = actionHash(x.action, x.nonce, x.vault);
      expect(strip(h)).toBe(x.hash);
      // sign directly (dummy actions are not agent types, so bypass the agent guard here)
      const sig = splitSig(await acct.signTypedData(l1TypedData(h, x.mainnet ? "mainnet" : "testnet")));
      expect({ r: strip(sig.r), s: strip(sig.s), v: sig.v }).toEqual(x.sig);
      if (["order", "cancel", "cancelByCloid"].includes(x.action.type) && x.vault === null) {
        const s2 = await signL1Action(raw, x.action, x.nonce, x.mainnet ? "mainnet" : "testnet");
        expect({ r: strip(s2.r), s: strip(s2.s), v: s2.v }).toEqual(x.sig);
      }
    });
  }
  test("phantom agent hash equals the production vector", () => {
    const x = v.l1.find((y: any) => y.name === "order-phantom-prod");
    expect(x.hash).toBe("0fcbeda5ae3c4950a548021552a4fea2226858c4453571bf3f24ba017eac2908");
  });
});

describe("R3 approveAgent vectors", async () => {
  const v = await fixture("vectors.json");
  for (const x of v.userSigned.filter((y: any) => y.primaryType === "HyperliquidTransaction:ApproveAgent")) {
    test(`${x.name} ${x.mainnet ? "mainnet" : "testnet"}`, async () => {
      const named = x.action.agentName !== "";
      const [base, , until] = named ? x.action.agentName.split(" ") : [undefined, undefined, undefined];
      const { typedData } = approveAgent({ agentAddress: x.action.agentAddress, agentName: base, validUntilMs: until ? Number(until) : undefined, nonce: x.action.nonce, mainnet: x.mainnet }, x.action.nonce);
      const sig = splitSig(await acct.signTypedData(typedData as any));
      expect({ r: strip(sig.r), s: strip(sig.s), v: sig.v }).toEqual(x.sig);
    });
  }
});
