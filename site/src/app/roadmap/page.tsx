import type { Metadata } from "next";

import { roadmap } from "@/lib/roadmap";
import { generateMetadata } from "@/utils/seo/generate-page-metadata";
import { PageShell } from "@/views/page-shell";
import { RoadmapTimeline } from "@/views/roadmap-timeline";

export const dynamic = "force-static";

export const metadata: Metadata = generateMetadata({
  title: "Roadmap",
  description: "The launch schedule: every planned update in release order, one an hour over three days.",
  url: "/roadmap/",
});

export default function RoadmapPage() {
  return (
    <PageShell
      label="Roadmap"
      icon="/assets/getting-started/icon-getting-started.svg"
      title="Roadmap"
      lead={`${roadmap.updates.length} updates, one an hour over ${roadmap.days} days from launch. The launch time is announced separately. Each update goes out only after its tests and checks pass; one that fails is held, never released broken. An update shows "Released" only once the public changelog lists it.`}
    >
      <RoadmapTimeline data={roadmap} />
    </PageShell>
  );
}
