// R13: `docker compose -f app/compose.yaml config` is valid; the image runs as non-root on a read-only root fs; the
// only writable volume is the sealed data dir; a DevSealer in the image is impossible (build arg + deletion).
// Docker parts run when Docker is installed; the image checks run when `subrosa-enclave-lane:test` has been built
// (docker build -f app/Dockerfile -t subrosa-enclave-lane:test .), else they say so and skip.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const APP = join(import.meta.dir, "../..");
const IMAGE = "subrosa-enclave-lane:test";
const sh = (cmd: string[]) => { const p = Bun.spawnSync(cmd, { cwd: APP, stdout: "pipe", stderr: "pipe" }); return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() }; };
const hasDocker = sh(["sh", "-c", "command -v docker"]).code === 0 && sh(["docker", "version", "--format", "{{.Server.Version}}"]).code === 0;
const hasImage = hasDocker && sh(["docker", "image", "inspect", IMAGE]).code === 0;

describe("R13 compose and image", () => {
  const df = readFileSync(join(APP, "Dockerfile"), "utf8");

  test("Dockerfile: dstack-only build arg, DevSealer deleted, production env, non-root user", () => {
    expect(df).toMatch(/ARG SEALER=dstack/);
    expect(df).toMatch(/if \[ "\$SEALER" != "dstack" \]; then .* exit 1; fi/);
    expect(df).toMatch(/rm -f app\/src\/enclave\/sealer-dev\.ts/);
    expect(df).toMatch(/ENV NODE_ENV=production ENCLAVE_SEALER=dstack ENCLAVE_DATA_DIR=\/data/);
    const users = [...df.matchAll(/^USER (.+)$/gm)].map((m) => m[1].trim());
    expect(users.at(-1)).toBe("1000:1000");
  });

  test.skipIf(!hasDocker)("compose config is valid; read-only, non-root, one writable volume at /data", () => {
    const r = sh(["docker", "compose", "-f", "compose.yaml", "config", "--format", "json"]);
    expect(r.code).toBe(0);
    const svc = JSON.parse(r.out).services.enclave;
    expect(svc.read_only).toBe(true);
    expect(svc.user).toBe("1000:1000");
    expect(svc.cap_drop).toEqual(["ALL"]);
    expect(svc.build.args.SEALER).toBe("dstack");
    const vols = svc.volumes as { type: string; target: string; source: string }[];
    const storage = vols.filter((v) => !v.target.endsWith(".sock"));
    expect(storage).toEqual([expect.objectContaining({ type: "volume", target: "/data" })]);
    for (const v of vols.filter((x) => x.target.endsWith(".sock"))) expect(v.target).toBe("/var/run/dstack.sock");
    expect(svc.tmpfs ?? []).toEqual([]);
  });

  test.skipIf(!hasDocker)("a non-dstack SEALER build arg is refused", () => {
    const r = sh(["sh", "-c", `printf 'FROM alpine\\nARG SEALER=dstack\\n%s\\n' "$(grep -m1 'if \\[ "\\$SEALER"' Dockerfile)" | docker build --build-arg SEALER=dev -t subrosa-enclave-lane:refuse - 2>&1`]);
    expect(r.code).not.toBe(0);
    expect(r.out + r.err).toMatch(/only the dstack sealer/);
  }, 60_000);

  test.skipIf(!hasImage)("image: uid 1000, read-only root, no DevSealer, refuses the dev sealer", () => {
    const name = `subrosa-enclave-verify-${process.pid}-${Date.now()}`;
    const r = sh(["docker", "run", "--rm", "--name", name, "--read-only", "-v", `${name}-data:/data`, "--entrypoint", "sh", IMAGE, "-c",
      "id -u; touch /srv/x 2>/dev/null && echo ROOT-WRITABLE || echo ROOT-RO; touch /data/x && echo DATA-RW; ls src/enclave | grep -c sealer-dev; echo NODE_ENV=$NODE_ENV"]);
    sh(["docker", "volume", "rm", "-f", `${name}-data`]);
    expect(r.out.split("\n")[0]).toBe("1000");
    expect(r.out).toContain("ROOT-RO");
    expect(r.out).toContain("DATA-RW");
    expect(r.out).toMatch(/^0$/m);
    expect(r.out).toContain("NODE_ENV=production");
    const name2 = `${name}-dev`;
    const d = sh(["docker", "run", "--rm", "--name", name2, "--read-only", "-e", "NET=testnet", "-e", "ENCLAVE_SEALER=dev", "-e", "ENCLAVE_VENUES=hl-tradexyz", IMAGE]);
    expect(d.code).toBe(1);
    expect(d.err).toMatch(/refusing to start: ENCLAVE_SEALER=dev refused with NODE_ENV=production/);
  }, 60_000);
});
