// DEV-TIPS keeper hygiene, Backend §4: three separate keys (trading, keeper intent-signer, ReceiptBoard reporter) in
// three separate containers; the KMS releases keys only to pinned devices (allowAnyDevice false).
import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import { bindKeyRole, KEY_ROLES, KeyRoleError, ROLE_OF_PATH, TRADING_ROOT_PATH, type KeyRole } from "../../src/enclave/keyroles";
import { DevSealer } from "../../src/enclave/sealer-dev";
import { KEEPER_PATH, REPORTER_PATH } from "../../src/enclave/vault";
import { testDir } from "./helpers";

const APP = path.resolve(import.meta.dir, "../..");
const compose = (Bun as unknown as { YAML: { parse(s: string): any } }).YAML.parse(fs.readFileSync(path.join(APP, "compose.yaml"), "utf8"));
const kms = JSON.parse(fs.readFileSync(path.join(APP, "kms.json"), "utf8"));
const PATH_OF: Record<KeyRole, string> = { trading: TRADING_ROOT_PATH, keeper: KEEPER_PATH, reporter: REPORTER_PATH };

describe("spec gaps: separate keys and pinned KMS devices", () => {
  test("three containers, one key role each, no two share a role, a volume or a key path", () => {
    const svcs = compose.services as Record<string, any>;
    const roles = Object.entries(svcs).map(([n, s]) => [n, s.environment?.ENCLAVE_KEY_ROLE] as const);
    expect(roles).toEqual([["enclave", "trading"], ["keeper", "keeper"], ["reporter", "reporter"]]);
    expect(new Set(roles.map((r) => r[1])).size).toBe(3);
    const vols = Object.values(svcs).map((s) => s.volumes.find((v: any) => v.target === "/data").source);
    expect(new Set(vols).size).toBe(3);
    expect(new Set(KEY_ROLES.map((r) => PATH_OF[r])).size).toBe(3);
    for (const r of KEY_ROLES) expect(ROLE_OF_PATH[PATH_OF[r]]).toBe(r);
    // every container runs the same pinned image, by digest
    const imgs = new Set(Object.values(svcs).map((s) => s.image));
    expect(imgs.size).toBe(1);
    expect([...imgs][0]).toMatch(/^subrosa-enclave@sha256:[0-9a-f]{64}$/);
    // the role is a literal, never taken from the host env
    for (const s of Object.values(svcs)) expect(String(s.environment.ENCLAVE_KEY_ROLE)).not.toContain("$");
  });

  test("each role derives only its own key, and the three keys differ", async () => {
    const dir = testDir("keyroles");
    const addrs: string[] = [];
    for (const role of KEY_ROLES) {
      const s = bindKeyRole(new DevSealer(dir), role);
      const seed = await s.deriveKey(PATH_OF[role]);
      addrs.push(privateKeyToAccount(`0x${Buffer.from(seed).toString("hex").slice(0, 64)}` as `0x${string}`).address);
      for (const other of KEY_ROLES) if (other !== role) await expect(s.deriveKey(PATH_OF[other])).rejects.toThrow(KeyRoleError);
      expect((await s.deriveKey("seal/v1")).length).toBeGreaterThan(0); // sealing keys stay usable
    }
    expect(new Set(addrs).size).toBe(3);
  });

  test("KMS: allowAnyDevice is false and device ids are pinned ids, one key path per role", () => {
    expect(kms.allowAnyDevice).toBe(false);
    expect(Array.isArray(kms.deviceIds)).toBe(true);
    for (const d of kms.deviceIds) expect(d).toMatch(/^(0x)?[0-9a-f]{64}$/);
    expect(new Set(kms.deviceIds).size).toBe(kms.deviceIds.length);
    const paths = Object.values(kms.keys as Record<string, { service: string; path: string }>);
    expect(new Set(paths.map((k) => k.path)).size).toBe(3);
    expect(new Set(paths.map((k) => k.service)).size).toBe(3);
    for (const [role, k] of Object.entries(kms.keys as Record<string, { service: string; path: string }>)) {
      expect(k.path).toBe(PATH_OF[role as KeyRole]);
      expect(compose.services[k.service].environment.ENCLAVE_KEY_ROLE).toBe(role);
    }
  });

  test("the measured manifest embeds this compose file byte for byte", () => {
    const m = JSON.parse(fs.readFileSync(path.join(APP, "app-compose.json"), "utf8"));
    expect(m.docker_compose_file).toBe(fs.readFileSync(path.join(APP, "compose.yaml"), "utf8"));
  });
});
