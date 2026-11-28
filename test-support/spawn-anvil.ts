// The one place TypeScript tests start a local anvil. Guarantees the chain dies with the test process, even on a crash,
// a timeout, Ctrl-C or SIGKILL (which no handler can catch), and only ever kills the PID this helper started.
//   - process "exit" (which also fires at the end of a bun test run; each test file still calls kill() in its own afterAll), SIGINT and SIGTERM all kill that one PID.
//   - A small watchdog shell (also ours) polls the parent PID and stops anvil if the parent vanishes (SIGKILL / crash),
//     and enforces a hard lifetime (default 15 min) because anvil has no lifetime flag of its own. POSIX sh only: on
//     Linux /bin/sh is dash, which has no $SECONDS (an empty $SECONDS ended the loop and killed anvil at once).
// Never uses pkill or a pattern kill.
import { spawn } from "node:child_process";
import { foundryBin } from "./foundry-bin";

export interface AnvilProc { pid: number; kill(): void }

const WATCHDOG = `P="$1"; L="$2"; shift 2
"$@" >/dev/null 2>&1 &
A=$!
echo "$A"
END=$(( $(date +%s) + L ))
trap 'kill "$A" 2>/dev/null' TERM INT EXIT
while kill -0 "$P" 2>/dev/null && kill -0 "$A" 2>/dev/null && [ "$(date +%s)" -lt "$END" ]; do sleep 1; done
kill "$A" 2>/dev/null
exit 0`;

const live = new Set<AnvilProc>();
let hooked = false;
function hook() {
  if (hooked) return;
  hooked = true;
  const killAll = () => { for (const a of live) a.kill(); };
  process.on("exit", killAll);
  for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
    process.on(sig, () => { killAll(); process.exit(code); });
  }
}

/** Spawns anvil with the given args. Resolves once the PID is known (the chain may still be booting). */
export async function spawnAnvil(args: string[], opts: { maxLifetimeSec?: number } = {}): Promise<AnvilProc> {
  hook();
  const bin = foundryBin("anvil");
  const life = String(opts.maxLifetimeSec ?? 900);
  const sh = spawn("/bin/sh", ["-c", WATCHDOG, "anvil-watchdog", String(process.pid), life, bin, ...args], { stdio: ["ignore", "pipe", "ignore"] });
  const pid = await new Promise<number>((res, rej) => {
    let buf = "";
    sh.stdout!.on("data", (d) => { buf += d; const n = parseInt(buf.split("\n")[0], 10); if (n > 0 && buf.includes("\n")) res(n); });
    sh.on("error", rej);
    sh.on("exit", () => rej(new Error("anvil watchdog exited early")));
  });
  sh.stdout!.destroy(); sh.removeAllListeners("exit");
  sh.unref();
  const a: AnvilProc = { pid, kill() { live.delete(a); try { process.kill(pid, "SIGTERM"); } catch { /* already gone */ } } };
  live.add(a);
  return a;
}
