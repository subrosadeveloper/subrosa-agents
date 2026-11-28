// WalletConnect (Reown): a phone or desktop wallet over the WalletConnect relay. The provider it returns is a plain
// EIP-1193 provider, so the wallet goes through injectedWallet unchanged: the same chain checks, the same one-signature
// derive and the same exit as a browser wallet. This module is loaded with import() on the click, so the main chunk
// does not carry the WalletConnect code. The project id is public (it is in every page that uses it); its domain
// allowlist on the Reown side is what limits it.
import { CHAINS } from "./chains";
import { injectedWallet, type WalletLike } from "./wallet";
import { brand } from "../sdk";

/** The chains offered to the wallet: Elysium first, then the rest the app knows. All optional, none required. */
export const WC_CHAINS = [99901, ...Object.keys(CHAINS).map(Number).filter((id) => id !== 99901)] as [number, ...number[]];

const RPC_MAP: Record<string, string> = Object.fromEntries(
  Object.values(CHAINS).map((c) => [String(c.id), c.rpcUrls.default.http[0]]),
);

interface WcProvider {
  request(a: { method: string; params?: unknown[] }): Promise<unknown>;
  enable(): Promise<unknown>;
  disconnect(): Promise<void>;
  on(event: string, f: (...a: unknown[]) => void): unknown;
}

let live: WcProvider | null = null;

/** Open the WalletConnect modal (QR on desktop, wallet list on a phone) and return the connected wallet. */
export async function walletConnectWallet(projectId: string): Promise<WalletLike> {
  if (!projectId) throw new Error("WalletConnect is not set up in this build. Use a browser wallet.");
  const { EthereumProvider } = await import("@walletconnect/ethereum-provider");
  const origin = globalThis.location?.origin ?? "https://app.subrosa-agents.com";
  const provider = (await EthereumProvider.init({
    projectId,
    optionalChains: WC_CHAINS,
    rpcMap: RPC_MAP,
    showQrModal: true,
    metadata: { name: brand.name, description: "Private agents. Your wallet only signs.", url: origin, icons: [] },
  })) as unknown as WcProvider;
  // a session left from an earlier visit is closed first so the modal always asks again
  if (live && live !== provider) await live.disconnect().catch(() => undefined);
  live = provider;
  provider.on("disconnect", () => { if (live === provider) live = null; });
  await provider.enable();
  return injectedWallet(provider);
}

