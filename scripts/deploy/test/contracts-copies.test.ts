// R9: one source. Every generated copy equals what gen-contracts.ts renders from contracts/deployments, byte for byte,
// and each chain entry equals its deployments file.
import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { COPIES, DEPLOYMENTS_DIR, render } from "../gen-contracts.ts";

describe("contracts copies", () => {
  test("each copy is byte-identical to a fresh render", () => {
    const text = render();
    for (const c of COPIES) expect(fs.readFileSync(c, "utf8")).toBe(text);
  });

  test("each chain entry equals its deployments file", () => {
    const files = fs.readdirSync(DEPLOYMENTS_DIR).filter((f) => /^\d+\.json$/.test(f));
    expect(files.length).toBeGreaterThan(0);
    for (const c of COPIES) {
      const copy = JSON.parse(fs.readFileSync(c, "utf8"));
      expect(Object.keys(copy).sort()).toEqual(files.map((f) => f.replace(".json", "")).sort());
      for (const f of files) expect(copy[f.replace(".json", "")]).toEqual(JSON.parse(fs.readFileSync(path.join(DEPLOYMENTS_DIR, f), "utf8")));
    }
  });

  test("a changed deployments file makes the render differ (the check can fail)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "subrosa-copies-"));
    for (const f of fs.readdirSync(DEPLOYMENTS_DIR).filter((x) => /^\d+\.json$/.test(x))) fs.copyFileSync(path.join(DEPLOYMENTS_DIR, f), path.join(dir, f));
    const j = JSON.parse(fs.readFileSync(path.join(dir, "31337.json"), "utf8"));
    j.addresses.AgentRegistry = "0x000000000000000000000000000000000000dEaD";
    fs.writeFileSync(path.join(dir, "31337.json"), JSON.stringify(j));
    expect(render(dir)).not.toBe(render());
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("a file whose chainId disagrees with its name is refused", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "subrosa-copies-"));
    fs.writeFileSync(path.join(dir, "99901.json"), JSON.stringify({ chainId: 99801, addresses: {} }));
    expect(() => render(dir)).toThrow("names chain 99801");
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
