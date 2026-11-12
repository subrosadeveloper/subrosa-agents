// Generates the app and web copies of the deployed addresses from the one source, contracts/deployments/<chainId>.json
// (written only by deploy.sh). Output: { "<chainId>": <that file, parsed> } in app/src/generated/contracts.json and
// web/src/generated/contracts.json. The SDK reads contracts/deployments/ directly.
//   bun scripts/deploy/gen-contracts.ts            write both copies
//   bun scripts/deploy/gen-contracts.ts --check    exit 1 if a copy differs from what would be generated
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dir, "../..");
export const DEPLOYMENTS_DIR = path.join(root, "contracts/deployments");
export const COPIES = [path.join(root, "app/src/generated/contracts.json"), path.join(root, "web/src/generated/contracts.json")];

export function render(dir: string = DEPLOYMENTS_DIR): string {
  const out: Record<string, unknown> = {};
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^\d+\.json$/.test(f)) : [];
  for (const f of files.sort((a, b) => Number.parseInt(a) - Number.parseInt(b))) {
    const id = f.replace(/\.json$/, "");
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    if (String(parsed.chainId) !== id) throw new Error(`${f} names chain ${parsed.chainId}`);
    out[id] = parsed;
  }
  return JSON.stringify(out, null, 2) + "\n";
}

if (import.meta.main) {
  const text = render();
  const check = process.argv.includes("--check");
  let bad = 0;
  for (const c of COPIES) {
    if (check) {
      const cur = fs.existsSync(c) ? fs.readFileSync(c, "utf8") : "";
      if (cur !== text) { console.error(`stale: ${path.relative(root, c)} (run bun scripts/deploy/gen-contracts.ts)`); bad++; }
    } else {
      fs.mkdirSync(path.dirname(c), { recursive: true });
      fs.writeFileSync(c, text);
      console.log(`wrote ${path.relative(root, c)}`);
    }
  }
  if (check && bad === 0) console.log("copies match contracts/deployments");
  process.exit(bad ? 1 : 0);
}
