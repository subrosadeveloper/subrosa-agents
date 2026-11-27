// One source of deployed addresses: backend/contracts/deployments/<chainId>.json, written by the deploy script.
// Shape: { "chainId": 99901, "addresses": { "AgentRegistry": "0x...", ... } } (a flat name -> address map also works).
import fs from "node:fs";
import { getAddress, type Address } from "viem";

export class DeploymentError extends Error {
  constructor(public code: "DEPLOYMENT_MISSING" | "DEPLOYMENT_INVALID", message: string) {
    super(`${code}: ${message}`);
    this.name = "DeploymentError";
  }
}

export const DEFAULT_DEPLOYMENTS_DIR = new URL("../../contracts/deployments/", import.meta.url);

export function loadDeployments(chainId: number, dir: URL | string = DEFAULT_DEPLOYMENTS_DIR): Record<string, Address> {
  const base = typeof dir === "string" ? new URL(dir.endsWith("/") ? `file://${dir}` : `file://${dir}/`) : dir;
  const file = new URL(`${chainId}.json`, base);
  if (!Number.isInteger(chainId) || chainId <= 0 || !fs.existsSync(file)) throw new DeploymentError("DEPLOYMENT_MISSING", `no deployment file for chain ${chainId}`);
  let raw: any;
  try { raw = JSON.parse(fs.readFileSync(file, "utf8")); } catch { throw new DeploymentError("DEPLOYMENT_INVALID", `${chainId}.json is not valid JSON`); }
  const map = raw && typeof raw.addresses === "object" && raw.addresses ? raw.addresses : raw;
  if (raw?.chainId !== undefined && Number(raw.chainId) !== chainId) throw new DeploymentError("DEPLOYMENT_INVALID", `${chainId}.json names chain ${raw.chainId}`);
  const out: Record<string, Address> = {};
  for (const [name, v] of Object.entries(map)) {
    if (name === "chainId") continue;
    try { out[name] = getAddress(String(v)); } catch { throw new DeploymentError("DEPLOYMENT_INVALID", `${name} is not an address`); }
  }
  return out;
}

export function deploymentAddress(chainId: number, name: string, dir?: URL | string): Address {
  const a = loadDeployments(chainId, dir)[name];
  if (!a) throw new DeploymentError("DEPLOYMENT_MISSING", `${name} not deployed on chain ${chainId}`);
  return a;
}
