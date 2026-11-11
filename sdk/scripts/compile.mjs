// Fallback compile (todo 01 not landed): solc-js over the contract sources copied under test/fixtures as TEST FIXTURES ONLY.
// Once backend/contracts/out holds forge artifacts, chain.test.ts prefers those and this script is not needed.
import solc from "solc";
import fs from "node:fs";
import path from "node:path";
const root = path.resolve(new URL(".", import.meta.url).pathname, "../test/fixtures/contracts-src/..");
const sources = {};
(function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (f.endsWith(".sol")) sources[path.relative(path.join(root, "contracts-src"), p)] = { content: fs.readFileSync(p, "utf8") }; } })(path.join(root, "contracts-src"));
const input = { language: "Solidity", sources, settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: process.env.EVM || "shanghai", outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } } } };
const out = JSON.parse(solc.compile(JSON.stringify(input)));
const errs = (out.errors || []).filter((e) => e.severity === "error");
for (const e of errs) console.error(e.formattedMessage);
if (errs.length) process.exit(1);
const dir = path.resolve(new URL(".", import.meta.url).pathname, "../test/out"); fs.mkdirSync(dir, { recursive: true });
for (const [, cs] of Object.entries(out.contracts)) for (const [name, c] of Object.entries(cs)) fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ abi: c.abi, bytecode: "0x" + c.evm.bytecode.object }));
console.log("compiled", Object.keys(sources).length, "files");
