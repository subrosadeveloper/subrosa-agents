// Row 66 (env): the model path is on by default and provider-agnostic. With no provider set (this build compiles
// none in: the owner's choice) it is on and proposes nothing. "off" turns it off; anything else refuses to start.
import { describe, expect, test } from "bun:test";
import { MODEL_PROVIDERS, proposerFromEnv, type ModelProvider } from "../proposer";

const KEY = "sk-test-not-a-real-key";
const echo: ModelProvider = { make: (key) => ({ async complete() { return key === KEY ? "[]" : "bad"; } }) };
const PROVIDERS = { echo };

describe("R8 proposer.env", () => {
  test("unset, empty or on -> on, provider unset: proposes nothing; off -> null", async () => {
    for (const env of [{}, { LLM_PROPOSER: "" }, { LLM_PROPOSER: "on" }]) {
      const p = proposerFromEnv(env);
      expect(p?.ready).toBe(false);
      expect(await p!.propose({} as never)).toEqual([]);
    }
    expect(proposerFromEnv({ LLM_PROPOSER: "off", LLM_PROVIDER: "echo", LLM_API_KEY: KEY, LLM_SPEND_CAP_USD: "5" }, PROVIDERS)).toBeNull();
  });
  test("this build compiles no provider in", () => { expect(Object.keys(MODEL_PROVIDERS)).toEqual([]); });

  test("an unknown switch or provider refuses to start", () => {
    for (const v of ["OFF", "true", "anthropic", "constructor", "__proto__", "on "]) {
      expect(() => proposerFromEnv({ LLM_PROPOSER: v })).toThrow("refusing to start");
    }
    for (const prov of ["anthropic", "constructor", "__proto__", "echo "]) {
      expect(() => proposerFromEnv({ LLM_PROVIDER: prov, LLM_API_KEY: KEY, LLM_SPEND_CAP_USD: "5" }, PROVIDERS)).toThrow("refusing to start");
    }
  });

  test("a provider needs LLM_API_KEY and LLM_SPEND_CAP_USD > 0", () => {
    expect(() => proposerFromEnv({ LLM_PROVIDER: "echo", LLM_SPEND_CAP_USD: "5" }, PROVIDERS)).toThrow("LLM_API_KEY");
    expect(() => proposerFromEnv({ LLM_PROVIDER: "echo", LLM_API_KEY: KEY }, PROVIDERS)).toThrow("LLM_SPEND_CAP_USD");
    for (const cap of ["0", "-5", "abc", "1e3", "", " 5"]) {
      expect(() => proposerFromEnv({ LLM_PROVIDER: "echo", LLM_API_KEY: KEY, LLM_SPEND_CAP_USD: cap }, PROVIDERS)).toThrow("LLM_SPEND_CAP_USD");
    }
    const p = proposerFromEnv({ LLM_PROVIDER: "echo", LLM_API_KEY: KEY, LLM_SPEND_CAP_USD: "12.5" }, PROVIDERS);
    expect(p?.name).toBe("echo");
    expect(p?.ready).toBe(true);
    expect(p?.spendCapUsd).toBe(12.5);
  });

  test("errors and the proposer object never carry the key", () => {
    try { proposerFromEnv({ LLM_PROVIDER: "echo", LLM_API_KEY: KEY, LLM_SPEND_CAP_USD: "0" }, PROVIDERS); } catch (e) {
      expect(String(e)).not.toContain(KEY);
    }
    const p = proposerFromEnv({ LLM_PROVIDER: "echo", LLM_API_KEY: KEY, LLM_SPEND_CAP_USD: "1" }, PROVIDERS);
    expect(JSON.stringify(p)).not.toContain(KEY);
  });
});
