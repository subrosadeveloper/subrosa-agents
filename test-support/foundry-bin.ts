// Where the tests find a Foundry tool (anvil, forge): an explicit ANVIL_BIN / FORGE_BIN, else ~/.foundry/bin (foundryup's
// place, as on a developer Mac), else the one on PATH (the public CI installs Foundry into the runner's tool cache).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function foundryBin(tool: "anvil" | "forge"): string {
  const env = process.env[`${tool.toUpperCase()}_BIN`];
  if (env) return env;
  const home = path.join(os.homedir(), ".foundry/bin", tool);
  if (fs.existsSync(home)) return home;
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    const p = path.join(dir, tool);
    if (dir && fs.existsSync(p)) return p;
  }
  return home; // not installed: the spawn fails and names the path it looked for
}
