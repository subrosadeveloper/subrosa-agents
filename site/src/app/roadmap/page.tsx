import type { Metadata } from "next";

import { generateMetadata } from "@/utils/seo/generate-page-metadata";
import { PageShell } from "@/views/page-shell";

export const dynamic = "force-static";

export const metadata: Metadata = generateMetadata({
  title: "Roadmap",
  description: "What Subrosa's first wave covers, and what comes in a later one.",
  url: "/roadmap/",
});

/** Only what the README and CHANGELOG already say. No dates. */
const stages: { title: string; status: string; items: string[] }[] = [
  {
    title: "First wave",
    status: "Launch scope",
    items: [
      "HyperCore perps, traded through the Hyperliquid API with a Hyperliquid agent key that cannot withdraw or send funds out of your account.",
      "HIP-3 RWA perps on the Hyperliquid HIP-3 dexes, the trade.xyz and Kinetiq dexes included.",
      "Your vault on Elysium holds USDC within your per-trade and per-day caps and funds your own venue account. It swaps nothing.",
      "Exit from your own wallet at any time, with no website, relayer or enclave running. Moving funds from Elysium back to HyperEVM over the canonical bridge takes about 24 hours.",
    ],
  },
  {
    title: "Later wave",
    status: "After the first wave",
    items: [
      "Elysium spot, traded through the vault.",
      "Vault swaps. They stay off until an on-chain price source exists on Elysium and is listed through the timelock.",
    ],
  },
];

export default function RoadmapPage() {
  return (
    <PageShell
      label="Roadmap"
      icon="/assets/getting-started/icon-getting-started.svg"
      title="Roadmap"
      lead="What the first wave covers and what comes in a later one. Subrosa is pre-launch and not deployed yet. This page carries no dates."
    >
      <ol className="flex flex-col">
        {stages.map((stage, i) => (
          <li key={stage.title} className="border-t dashes-x dash-line-dashed pt-8 pb-12 to-phone:pb-8">
            <p className="text-body-s text-muted">{`0${i + 1} · ${stage.status}`}</p>
            <h2 className="pt-3 text-h3 text-ink to-laptop:text-h3-md">{stage.title}</h2>
            <ul className="flex list-disc flex-col gap-3 pt-5 pl-5 text-body-m text-muted">
              {stage.items.map((item) => <li key={item}>{item}</li>)}
            </ul>
          </li>
        ))}
        <li className="border-t dashes-x dash-line-dashed pt-8">
          <p className="text-body-s text-muted">Coming soon</p>
          <p className="pt-3 text-body-m text-muted">Anything beyond these two waves is added here once it is planned. Every shipped change is listed in the changelog.</p>
        </li>
      </ol>
    </PageShell>
  );
}
