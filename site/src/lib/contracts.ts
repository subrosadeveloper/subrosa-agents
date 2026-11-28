import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * The deployed contracts, read at build time (server only; the export is static) from the one deploy record,
 * app/deployments/<chainId>.json, the same file .github/scripts/readme-deployments.py checks the README against.
 * No record yet means not deployed yet.
 */
export const CONTRACTS_CHAIN = {
  id: 99901,
  name: "Elysium",
  explorer: "https://elysium.kinetiq.xyz/explorer",
  sourcify: "https://repo.sourcify.dev",
} as const;

export interface DeployedContract {
  name: string;
  address: string;
  explorerUrl: string;
  sourcifyUrl: string;
}

export const deploymentPath = (chainId: number = CONTRACTS_CHAIN.id) =>
  path.join(process.cwd(), "..", "app", "deployments", `${chainId}.json`);

export function parseDeployment(source: string, chainId: number = CONTRACTS_CHAIN.id): DeployedContract[] {
  const record = JSON.parse(source) as { chainId?: number; addresses?: Record<string, string> };
  if (record.chainId !== chainId) throw new Error(`deploy record names chain ${record.chainId}, expected ${chainId}`);
  return Object.entries(record.addresses ?? {}).map(([name, address]) => {
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error(`deploy record: ${name} is not an address`);
    return {
      name,
      address,
      explorerUrl: `${CONTRACTS_CHAIN.explorer}/address/${address}`,
      sourcifyUrl: `${CONTRACTS_CHAIN.sourcify}/${chainId}/${address}`,
    };
  });
}

/** null = no deploy record for the chain yet. */
export function readDeployment(file: string = deploymentPath()): DeployedContract[] | null {
  return existsSync(file) ? parseDeployment(readFileSync(file, "utf8")) : null;
}
