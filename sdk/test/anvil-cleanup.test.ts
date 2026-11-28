// Named test: an anvil started through the helper is gone within seconds after its test process is killed abruptly.
import { it, expect } from "bun:test";
import { spawn } from "node:child_process";

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const helper = new URL("../../app/test/support/spawn-anvil.ts", import.meta.url).pathname;

for (const sig of ["SIGKILL", "SIGTERM"] as const) {
  it(`anvil_dies_when_test_process_is_killed_${sig}`, async () => {
    const script = `import { spawnAnvil } from ${JSON.stringify(helper)};
const a = await spawnAnvil(["--port","0","--silent"]); console.log("PID " + a.pid); setInterval(() => {}, 1000);`;
    const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "inherit"] });
    const pid = await new Promise<number>((res, rej) => {
      let b = ""; const t = setTimeout(() => rej(new Error("no pid")), 10000);
      child.stdout.on("data", (d) => { b += d; const m = /PID (\d+)/.exec(b); if (m) { clearTimeout(t); res(+m[1]); } });
    });
    expect(alive(pid)).toBe(true);
    child.kill(sig);
    let gone = false;
    for (let i = 0; i < 80 && !gone; i++) { await Bun.sleep(100); gone = !alive(pid); }
    if (!gone) { try { process.kill(pid, "SIGTERM"); } catch {} }
    expect(gone).toBe(true);
  }, 30000);
}
