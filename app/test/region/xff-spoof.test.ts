import { expect, test } from "bun:test";
import { countryFrom } from "../../src/region/index";

// Fake DB: 1.1.1.1 = DE (open), 9.9.9.9 = US (closed), 10.x = our proxies.
const lookup = (ip: string) => ({ "1.1.1.1": "DE", "9.9.9.9": "US" } as Record<string, string>)[ip];
const opts = { peerIp: "10.0.0.5", trustedProxies: ["10.0.0.0/8"], lookup };
const req = (xff?: string) => new Request("http://x/", { headers: xff ? { "x-forwarded-for": xff } : {} });

test("db mode: a client-forged left-most X-Forwarded-For entry is ignored", () => {
  // Client in the US sends "1.1.1.1"; our proxy appends the real address 9.9.9.9.
  expect(countryFrom(req("1.1.1.1, 9.9.9.9"), "db", opts)).toBe("US");
});

test("db mode: our own proxy hops on the right are skipped", () => {
  expect(countryFrom(req("1.1.1.1, 10.0.0.7"), "db", opts)).toBe("DE");
  expect(countryFrom(req("1.1.1.1, 9.9.9.9, 10.0.0.7, 10.0.0.8"), "db", opts)).toBe("US");
});

test("db mode: a trusted proxy with no client address is unknown (closed)", () => {
  expect(countryFrom(req(), "db", opts)).toBeUndefined();
  expect(countryFrom(req("10.0.0.7"), "db", opts)).toBeUndefined();
});

test("db mode: an untrusted peer's X-Forwarded-For is never read", () => {
  expect(countryFrom(req("1.1.1.1"), "db", { ...opts, peerIp: "9.9.9.9" })).toBe("US");
});
