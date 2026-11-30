// The "exit without the website" guide (/exit-without-website/). A static page, so it is served even when the app,
// the relayer and the enclave are all down. Function names and signatures are the deployed contracts' own
// (contracts/src/AgentVault.sol, AgentVaultFactory.sol); quoted lines are the Elysium specs' wording word for word
// (docs/source/elysium-2026-11-27). test/dashboard/exit-guide.test.ts checks every named function against the source.

export interface GuideSection {
  title: string;
  paragraphs: string[];
  /** Commands or call signatures, shown as code. */
  code?: string[];
}

/** Lines quoted from the specs, shown as quotes. */
export const exitGuideQuotes: { text: string; source: string }[] = [
  { text: "You can revoke the agent and take everything out with one signature, at any time.", source: "Overview" },
  { text: "No KYC. No custody. The exit is never gated.", source: "Overview" },
  { text: "No pause, no registry check, no delay. `type(uint256).max` means the full balance.", source: "Backend, AgentVault.withdraw" },
];

export const exitGuideLead =
  "How to take everything out of your Subrosa accounts with only your wallet and the chain: no website, no relayer and no enclave of ours. Every step below is a contract call or a Hyperliquid action you sign yourself.";

export const exitGuide: GuideSection[] = [
  {
    title: "What you need",
    paragraphs: [
      "The wallet you connected to Subrosa, a public Elysium RPC (chain ID 99901) and Hyperliquid's public API. Subrosa's own services are not needed for any step.",
      "The contract addresses are on the Contracts page of this site, built from the deploy record.",
    ],
    code: ["Elysium RPC: https://rpc.elysium.kinetiq.xyz", "Hyperliquid API: https://api.hyperliquid.xyz"],
  },
  {
    title: "1. Find your strategy accounts",
    paragraphs: [
      "Your strategy accounts (masters) are derived from one signature by your wallet, the same message the app asks you to sign. The same wallet derives the same accounts on any device; nothing is stored on a server.",
      "Each account's vault address is fixed before the vault exists: AgentVaultFactory.vaultOf(owner, salt) returns it, and the factory's VaultOpened(vault, owner, salt) events list every vault an account opened.",
    ],
    code: ["/bin/bash app/scripts/exit/derive.sh --index 0 --count 3", "vaultOf(address owner, bytes32 salt) returns (address)"],
  },
  {
    title: "2. Stop the agent and withdraw from each vault on Elysium",
    paragraphs: [
      "Each vault's owner is its strategy account. The account signs, and any wallet can send the signed call to AgentVaultFactory. Sending it from your own wallet pays the gas from that wallet, which links that wallet to the account on chain.",
      "revokeBySig clears the agent and its expiry. withdrawBySig sends one token to the address you choose; an amount of type(uint256).max sends the full balance. Repeat it for each token the vault holds. The signatures are EIP-712 with the domain \"Agent Vaults\", version 1, chain ID 99901, and one nonce per owner.",
      "The strategy account can also call the vault directly (it then needs a little HYPE for gas): revoke(), withdraw(token, to, amount), and withdrawEth(to, amount) for any HYPE in the vault.",
    ],
    code: [
      "revokeBySig(address vault, uint256 deadline, bytes sig)",
      "withdrawBySig(address vault, address token, address to, uint256 amount, uint256 deadline, bytes sig)",
      "Revoke(address vault,uint256 nonce,uint256 deadline)",
      "Withdraw(address vault,address token,address to,uint256 amount,uint256 nonce,uint256 deadline)",
      "revoke()",
      "withdraw(address token, address to, uint256 amount)",
      "withdrawEth(address to, uint256 amount)",
    ],
  },
  {
    title: "3. Take your funds out of Hyperliquid",
    paragraphs: [
      "Hyperliquid keeps margin per dex and pays a withdrawal only from the main account. Each action below is signed by the strategy account itself; the agent key cannot sign any of them.",
      "Move free spot USDC to perp with usdClassTransfer (toPerp). Move free USDC from each dex (for example the xyz dex of trade.xyz) to the main account with sendAsset, to the account itself. Then withdraw3 to your address: Hyperliquid pays it out on Arbitrum. Margin held by open positions comes free once you close them on Hyperliquid.",
      "The agent key can trade but cannot withdraw or send funds. It expires by itself. To remove it sooner, the account approves another address under the same agent name (approveAgent): Hyperliquid then deregisters the old key. The agent names on an account are listed by the info request extraAgents.",
    ],
    code: ["usdClassTransfer (toPerp: true)", "sendAsset (destination: the account itself)", "withdraw3 (destination: your address)", "approveAgent (same agentName, new address)"],
  },
  {
    title: "4. Bring funds back to HyperEVM",
    paragraphs: [
      "Funds withdrawn from a vault arrive at your address on Elysium. Moving them back to HyperEVM over the canonical bridge takes about 24 hours (the specs: \"~24h challenge period on the canonical path\"). Nothing here can make it faster, and nothing here can stop it.",
    ],
  },
  {
    title: "If Elysium will not take your transactions",
    paragraphs: [
      "Elysium is an Arbitrum Orbit chain on HyperEVM. If its sequencer refuses or stops taking your exit calls for hours, there is a slower route that needs no one's permission: sign the Elysium transaction without sending it, then put it in Elysium's delayed inbox on HyperEVM (chain 999) from any wallet with a little HYPE.",
      "The sequencer normally takes delayed messages in soon after. If it does not, anyone can force the message in once it is 86,400 seconds (about 24 hours) and 69,120 HyperEVM blocks old, with forceInclusion on the SequencerInbox.",
    ],
    code: [
      "Inbox (delayed inbox): 0xce59f8B65ad41C9DAE4c07A0571a39824bD92cff",
      "SequencerInbox: 0x7f3Ff53aecB87261206ad3bDc27A88b6D8420fa6",
      "cast send 0xce59f8B65ad41C9DAE4c07A0571a39824bD92cff 'sendL2Message(bytes)' 0x04<signed tx without 0x> --rpc-url https://rpc.hyperliquid.xyz/evm",
    ],
  },
  {
    title: "The same steps as scripts",
    paragraphs: [
      "The source repository has these steps as scripts in app/scripts/exit. Every run is a dry run that changes nothing until you add --execute, and a run after a full exit prints \"nothing left\".",
    ],
    code: [
      "/bin/bash app/scripts/exit/exit.sh --chain 99901 --rpc https://rpc.elysium.kinetiq.xyz --to 0xYOUR_WALLET --venues",
      "/bin/bash app/scripts/exit/exit.sh --chain 99901 --rpc https://rpc.elysium.kinetiq.xyz --to 0xYOUR_WALLET --venues --execute --self-submit --wallet ledger",
      "/bin/bash app/scripts/exit/exit.sh --forced-inclusion",
    ],
  },
];
