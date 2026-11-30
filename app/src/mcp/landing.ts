// The landing page at GET / (and GET /mcp from a browser). No script, CSP default-src 'none', noindex. The endpoint
// comes from config, never from the Host header. Copy claims only what a caller can check with tools/list and the tools.
import type { ToolDef } from "./tools";

export const LANDING_HEADERS = {
  "content-security-policy": "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
} as const;

export function setupLines(endpoint: string) {
  return {
    claudeCode: `claude mcp add --transport http subrosa ${endpoint}`,
    codex: `[mcp_servers.subrosa]\nurl = "${endpoint}"`,
    cursor: JSON.stringify({ mcpServers: { subrosa: { url: endpoint } } }),
    json: JSON.stringify({ mcpServers: { subrosa: { type: "http", url: endpoint } } }),
  };
}

const NOTES = [
  "This address is for AI agents, not for people: it speaks MCP (JSON-RPC over streamable HTTP, POST only).",
  "Tool names start with sbr_, short for Subrosa. It is not a token ticker.",
  "Public and keyless: this server holds no key, signs nothing and sends nothing. Prepare tools return unsigned transactions for the vault owner's own wallet (fund-venue: for the vault's agent key).",
  "The limits on an agent are the AgentVault policy on chain (day cap, per-trade cap, slippage, expiry, revoke). The owner can withdraw at any time without the agent or this server.",
  "Until the Subrosa contracts are deployed on this chain, tools that need them answer NOT_DEPLOYED.",
  "Limits here: 60 tool calls a minute per caller (240 per IPv6 /48), 32 calls in flight, 64 KB per request, 20 messages per batch, no sessions.",
];

export function landingJson(endpoint: string, chainId: number, tools: ToolDef[]) {
  return { name: "Subrosa MCP server", forAgents: true, endpoint, transport: "streamable-http (POST, JSON responses)", chainId,
    toolPrefix: "sbr_ (short for Subrosa, not a ticker)", notes: NOTES, setup: setupLines(endpoint),
    tools: tools.map((t) => ({ name: t.name, description: t.description })) };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function landingHtml(endpoint: string, chainId: number, tools: ToolDef[]): string {
  const s = setupLines(endpoint);
  const pre = (label: string, body: string) => `<h3>${esc(label)}</h3><pre>${esc(body)}</pre>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex, nofollow">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Subrosa MCP server (for AI agents)</title>
</head><body>
<h1>This address is for AI agents</h1>
<p>Endpoint: <code>${esc(endpoint)}</code> (chain ${chainId})</p>
<ul>${NOTES.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>
<h2>Set up</h2>
${pre("Claude Code", s.claudeCode)}${pre("Codex (~/.codex/config.toml)", s.codex)}${pre("Cursor (~/.cursor/mcp.json)", s.cursor)}${pre("Any MCP client (JSON)", s.json)}
<h2>Tools</h2>
<ul>${tools.map((t) => `<li><code>${esc(t.name)}</code>: ${esc(t.description)}</li>`).join("")}</ul>
</body></html>`;
}
