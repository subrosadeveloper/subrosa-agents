// The reporter in the CVM reads ReceiptBoard's address from app/deployments/<chainId>.json (statements/main.ts via
// sdk/src/deployments.ts DEFAULT_DEPLOYMENTS_DIR). Nothing can place a file inside the CVM (read-only root fs, sealed
// /data), so the image must carry the chain records; without them the reporter never starts on any chain.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const APP = join(import.meta.dir, "../..");
const df = readFileSync(join(APP, "Dockerfile"), "utf8");
const line = df.split("\n").find((l) => /^COPY app\/deployments\//.test(l)) ?? "";
const glob = /^COPY app\/deployments\/(\S+) app\/deployments\/$/.exec(line)?.[1] ?? "";
const match = (name: string) => glob === "[0-9]*[0-9].json" && /^[0-9](.*[0-9])?\.json$/.test(name);

describe("image carries the chain deployment records", () => {
  test("the build stage copies app/deployments/<digits>.json to where DEFAULT_DEPLOYMENTS_DIR points (/srv/app/deployments)", () => {
    expect(glob).toBe("[0-9]*[0-9].json");
    const sdk = readFileSync(join(APP, "../sdk/src/deployments.ts"), "utf8");
    expect(sdk).toMatch(/DEFAULT_DEPLOYMENTS_DIR = new URL\("\.\.\/\.\.\/app\/deployments\/", import\.meta\.url\)/);
    expect(df.indexOf(line)).toBeLessThan(df.indexOf("FROM oven/bun", df.indexOf("AS build") + 1)); // build stage, copied by /srv
  });

  test("the glob takes 99901.json and 31337.json, never the books env or the enclave record", () => {
    expect(existsSync(join(APP, "deployments/99901.json"))).toBe(true);
    for (const f of readdirSync(join(APP, "deployments"))) if (/^[0-9]+\.json$/.test(f)) expect(match(f)).toBe(true);
    for (const f of ["99901.books.env", "99901.enclave.json", "31337.books.env"]) expect(match(f)).toBe(false);
  });
});
