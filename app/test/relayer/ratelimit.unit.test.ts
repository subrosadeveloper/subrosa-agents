// RC3 unit: client keys (IPv6 grouped by /64, proxies walked from the right) and token-bucket refill.
import { expect, test } from "bun:test";
import { Buckets, clientIp, clientPrefix } from "../../src/relayer/ratelimit";

test("RC3 clientPrefix groups IPv6 by /64 and keeps IPv4 whole", () => {
  expect(clientPrefix("2001:db8:1:2:aaaa::1")).toBe(clientPrefix("2001:0db8:0001:0002:ffff:1:2:3"));
  expect(clientPrefix("2001:db8:1:2::1")).not.toBe(clientPrefix("2001:db8:1:3::1"));
  expect(clientPrefix("::ffff:198.51.100.7")).toBe("198.51.100.7");
  expect(clientPrefix("198.51.100.7")).not.toBe(clientPrefix("198.51.100.8"));
});

test("RC3 clientIp trusts X-Forwarded-For only from our proxies, right-most untrusted hop", () => {
  const req = (xff?: string) => new Request("http://x/", { headers: xff ? { "X-Forwarded-For": xff } : {} });
  expect(clientIp(req("1.1.1.1"), "203.0.113.4", ["127.0.0.1"])).toBe("203.0.113.4"); // not a proxy: header ignored
  expect(clientIp(req("6.6.6.6, 192.0.2.1, 127.0.0.1"), "127.0.0.1", ["127.0.0.1"])).toBe("192.0.2.1");
  expect(clientIp(req(), "127.0.0.1", ["127.0.0.1"])).toBeUndefined();
});

test("RC3 buckets refuse past the burst and refill with time", () => {
  let t = 0;
  const b = new Buckets({ perMin: 6, burst: 6 }, () => t);
  for (let i = 0; i < 6; i++) expect(b.take("k")).toBe(true);
  expect(b.take("k")).toBe(false);
  expect(b.take("other")).toBe(true);
  t += 10_000; expect(b.take("k")).toBe(true); expect(b.take("k")).toBe(false);
  const small = new Buckets({ perMin: 1, burst: 1 }, () => t, 3);
  for (let i = 0; i < 10; i++) small.take("k" + i);
  expect(small.size).toBeLessThanOrEqual(3);
});
