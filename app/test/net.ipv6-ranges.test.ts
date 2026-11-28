// Trusted-proxy matching (app/src/net.ts) for RELAYER_TRUSTED_PROXIES, the enclave limits and MCP_TRUSTED_PROXIES:
// exact addresses, IPv4 CIDRs and IPv6 CIDRs (port of the net part of U60, dropped with the region removal).
import { describe, expect, test } from "bun:test";
import { inRange, ipv6ToBigInt } from "../src/net";
import { clientIp } from "../src/relayer/ratelimit";
import { callerAddress } from "../src/mcp/limits";
import { loadConfig } from "../src/mcp/config";

describe("ipv6ToBigInt", () => {
  test("parses full, shorthand, bracketed, zoned and dotted-tail forms", () => {
    expect(ipv6ToBigInt("::")).toBe(0n);
    expect(ipv6ToBigInt("::1")).toBe(1n);
    expect(ipv6ToBigInt("2001:db8::1")).toBe(ipv6ToBigInt("2001:0db8:0000:0000:0000:0000:0000:0001"));
    expect(ipv6ToBigInt("[2001:db8::1]")).toBe(ipv6ToBigInt("2001:db8::1"));
    expect(ipv6ToBigInt("fe80::1%en0")).toBe(ipv6ToBigInt("fe80::1"));
    expect(ipv6ToBigInt("::ffff:10.0.0.1")).toBe((0xffffn << 32n) | 0x0a000001n);
  });
  test("refuses junk", () => {
    for (const s of ["1.2.3.4", "2001:db8::1::2", "1:2:3:4:5:6:7:8:9", "2001:db8::g", "1:2:3", "", "12345::"]) expect(ipv6ToBigInt(s)).toBeUndefined();
  });
});

describe("inRange", () => {
  test("IPv6 CIDRs match any address inside, in any spelling", () => {
    expect(inRange("2001:db8:ffff::1", ["2001:db8::/32"])).toBe(true);
    expect(inRange("2001:0DB8:0:0::5", ["2001:db8::/32"])).toBe(true);
    expect(inRange("2001:db9::1", ["2001:db8::/32"])).toBe(false);
    expect(inRange("2001:db8::1", ["::/0"])).toBe(true);
    expect(inRange("2606:4700::6810:1", ["2606:4700::/32", "10.0.0.0/8"])).toBe(true);
  });
  test("an exact IPv6 address matches any spelling of itself, nothing else", () => {
    expect(inRange("::1", ["0:0:0:0:0:0:0:1"])).toBe(true);
    expect(inRange("::2", ["::1"])).toBe(false);
  });
  test("IPv4 exact and CIDR still work, mapped addresses included; bad ranges never match", () => {
    expect(inRange("10.1.2.3", ["10.0.0.0/8"])).toBe(true);
    expect(inRange("::ffff:10.1.2.3", ["10.0.0.0/8"])).toBe(true);
    expect(inRange("127.0.0.1", ["127.0.0.1"])).toBe(true);
    expect(inRange("11.0.0.1", ["10.0.0.0/8"])).toBe(false);
    expect(inRange("2001:db8::1", ["2001:db8::/129", "2001:db8::/x", "10.0.0.0/8"])).toBe(false);
    expect(inRange("10.0.0.1", ["2001:db8::/32"])).toBe(false);
  });
});

describe("the callers use it", () => {
  test("relayer: a peer inside a trusted IPv6 range is skipped as a proxy", () => {
    const req = new Request("http://x/", { headers: { "x-forwarded-for": "198.51.100.7" } });
    expect(clientIp(req, "2001:db8:1::5", ["2001:db8::/32"])).toBe("198.51.100.7");
    expect(clientIp(req, "2001:db9::5", ["2001:db8::/32"])).toBe("2001:db9::5");
  });
  test("MCP: MCP_TRUSTED_PROXIES accepts IPv6 and IPv4 CIDRs, and the header is read only from inside them", () => {
    const cfg = loadConfig({ MCP_PUBLIC: "1", MCP_DEPLOYED_SHA: "abcdef1", MCP_TRUSTED_PROXIES: "127.0.0.1,::1,2001:db8::/32,10.0.0.0/8" });
    expect(callerAddress("2001:db8:5::1", "198.51.100.7", cfg.trustedProxies)).toBe("198.51.100.7");
    expect(callerAddress("10.9.9.9", "198.51.100.8", cfg.trustedProxies)).toBe("198.51.100.8");
    expect(callerAddress("2001:db9::1", "198.51.100.7", cfg.trustedProxies)).toBe("2001:db9::1");
    expect(() => loadConfig({ MCP_PUBLIC: "1", MCP_DEPLOYED_SHA: "abcdef1", MCP_TRUSTED_PROXIES: "example.com" })).toThrow("MCP_TRUSTED_PROXIES");
  });
});
