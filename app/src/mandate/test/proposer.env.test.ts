// R8 (env): the model proposer is off by default; unknown values refuse to start; on needs a key and a spend cap.
import { describe, expect, test } from "bun:test";
import { proposerFromEnv } from "../proposer";

const KEY = "sk-test-not-a-real-key";

describe("R8 proposer.env", () => {
  test("unset, empty or off -> null", () => {
    expect(proposerFromEnv({})).toBeNull();
    expect(proposerFromEnv({ LLM_PROPOSER: "" })).toBeNull();
    expect(proposerFromEnv({ LLM_PROPOSER: "off", ANTHROPIC_API_KEY: KEY, LLM_SPEND_CAP_USD: "5" })).toBeNull();
  });

  test("an unknown value refuses to start", () => {
    for (const v of ["on", "OFF", "true", "gpt", "constructor", "__proto__", "anthropic "]) {
      expect(() => proposerFromEnv({ LLM_PROPOSER: v, ANTHROPIC_API_KEY: KEY, LLM_SPEND_CAP_USD: "5" })).toThrow("refusing to start");
    }
  });

  test("turning it on needs both the key and LLM_SPEND_CAP_USD > 0", () => {
    expect(() => proposerFromEnv({ LLM_PROPOSER: "anthropic", LLM_SPEND_CAP_USD: "5" })).toThrow("ANTHROPIC_API_KEY");
    expect(() => proposerFromEnv({ LLM_PROPOSER: "anthropic", ANTHROPIC_API_KEY: KEY })).toThrow("LLM_SPEND_CAP_USD");
    for (const cap of ["0", "-5", "abc", "1e3", "", " 5"]) {
      expect(() => proposerFromEnv({ LLM_PROPOSER: "anthropic", ANTHROPIC_API_KEY: KEY, LLM_SPEND_CAP_USD: cap })).toThrow("LLM_SPEND_CAP_USD");
    }
    const p = proposerFromEnv({ LLM_PROPOSER: "anthropic", ANTHROPIC_API_KEY: KEY, LLM_SPEND_CAP_USD: "12.5" });
    expect(p?.name).toBe("anthropic");
    expect(p?.spendCapUsd).toBe(12.5);
  });

  test("errors never echo the key", () => {
    try { proposerFromEnv({ LLM_PROPOSER: "anthropic", ANTHROPIC_API_KEY: KEY, LLM_SPEND_CAP_USD: "0" }); } catch (e) {
      expect(String(e)).not.toContain(KEY);
    }
    const p = proposerFromEnv({ LLM_PROPOSER: "anthropic", ANTHROPIC_API_KEY: KEY, LLM_SPEND_CAP_USD: "1" });
    expect(JSON.stringify(p)).not.toContain(KEY);
  });
});
