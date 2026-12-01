// R13: `docker compose -f app/compose.yaml config` is valid; the image runs as non-root on a read-only root fs; the
// writable volumes are the sealed data dir and the tags-only subtags dir (D81); a DevSealer in the image is impossible (build arg + deletion).
// Docker parts run when Docker is installed; the image checks run when `subrosa-enclave-lane:test` has been built
// (docker build -f app/Dockerfile -t subrosa-enclave-lane:test .), else they say so and skip.
// FS-2: every image is named by digest (base images, the enclave image, the simulator), the install runs no package
// scripts, and app-compose.json (what dstack measures) embeds compose.yaml byte for byte.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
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

  test.skipIf(!hasDocker)("compose config is valid; read-only, non-root, writable volumes at /data and /subtags (D81) only", () => {
    const r = sh(["docker", "compose", "-f", "compose.yaml", "config", "--format", "json"]);
    expect(r.code).toBe(0);
    const svc = JSON.parse(r.out).services.enclave;
    expect(svc.read_only).toBe(true);
    expect(svc.user).toBe("1000:1000");
    expect(svc.cap_drop).toEqual(["ALL"]);
    expect(svc.build).toBeUndefined(); // the measured compose never builds: it names one image by digest
    expect(svc.image).toMatch(/^subrosa-enclave@sha256:[0-9a-f]{64}$/);
    const vols = svc.volumes as { type: string; target: string; source: string }[];
    const storage = vols.filter((v) => !v.target.endsWith(".sock"));
    expect(storage).toEqual([expect.objectContaining({ type: "volume", target: "/data" }), expect.objectContaining({ type: "volume", source: "subtags", target: "/subtags" })]);
    for (const v of vols.filter((x) => x.target.endsWith(".sock"))) expect(v.target).toBe("/var/run/dstack.sock");
    expect(svc.tmpfs ?? []).toEqual([]);
  });

  test("FS-2: base images, the enclave image and the simulator are pinned by digest; no install scripts", () => {
    const pinned = /^[a-z0-9./_-]+(:[A-Za-z0-9._-]+)?@sha256:[0-9a-f]{64}$/;
    const froms = (text: string) => [...text.matchAll(/^FROM (\S+)/gm)].map((m) => m[1]);
    const images = (text: string) => [...text.matchAll(/^\s*image:\s*(\S+)\s*$/gm)].map((m) => m[1]);
    const sim = readFileSync(join(APP, "enclave-sim/Dockerfile.simulator"), "utf8");
    expect(froms(df).length).toBe(2);
    expect(froms(sim).length).toBe(2);
    for (const f of [...froms(df), ...froms(sim)]) expect(f).toMatch(pinned);
    expect(df).not.toMatch(/^ARG .*IMAGE/m); // the base cannot be swapped by a build arg
    expect(sim).toMatch(/ARG DSTACK_COMMIT=[0-9a-f]{40}\n/);
    const installs = [...df.matchAll(/bun install[^&\n]*/g)].map((m) => m[0]);
    expect(installs.length).toBe(1);
    expect(installs[0]).toContain("--frozen-lockfile");
    expect(installs[0]).toContain("--ignore-scripts");
    const main = images(readFileSync(join(APP, "compose.yaml"), "utf8"));
    const overlay = images(readFileSync(join(APP, "compose.sim.yaml"), "utf8"));
    // three containers (trading, keeper, reporter: three separate keys) run the one pinned image
    expect(main.length).toBe(3);
    expect(new Set(main).size).toBe(1);
    expect(overlay.length).toBe(1);
    for (const i of [...main, ...overlay]) { expect(i).toMatch(pinned); expect(i).not.toMatch(/@sha256:0{64}$/); }
  });

  test("FS-2: app-compose.json embeds compose.yaml byte for byte (the compose hash is its sha256)", () => {
    const raw = readFileSync(join(APP, "app-compose.json"));
    const m = JSON.parse(raw.toString("utf8"));
    expect(m.docker_compose_file).toBe(readFileSync(join(APP, "compose.yaml"), "utf8"));
    expect(m.runner).toBe("docker-compose");
    expect(m.kms_enabled).toBe(true);
    expect(m.public_logs).toBe(false);
    expect(m.pre_launch_script).toBeUndefined();
    // the host may set only the keys the compose file forwards
    const forwarded = [...new Set([...m.docker_compose_file.matchAll(/\$\{([A-Z0-9_]+)(?::-[^}]*)?\}/g)].map((x: RegExpMatchArray) => x[1]))].sort();
    expect(m.allowed_envs).toEqual(forwarded);
    expect(raw.toString("utf8")).toBe(JSON.stringify(m)); // canonical bytes: no whitespace, no trailing newline
    expect(createHash("sha256").update(raw).digest("hex")).toMatch(/^[0-9a-f]{64}$/);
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
