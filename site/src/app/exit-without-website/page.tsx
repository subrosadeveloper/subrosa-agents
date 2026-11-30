import type { Metadata } from "next";

import { exitGuide, exitGuideLead, exitGuideQuotes } from "@/data/exit-guide";
import { generateMetadata } from "@/utils/seo/generate-page-metadata";
import { PageShell } from "@/views/page-shell";

// Static, like /contracts and /changelog (same metadata and sitemap choice), so it is served even when the app is down.
export const dynamic = "force-static";

export const metadata: Metadata = generateMetadata({
  title: "Exit without the website",
  description: "How to take everything out of Subrosa with only your wallet and the chain: the contract calls and the Hyperliquid steps.",
  url: "/exit-without-website/",
});

export default function ExitWithoutWebsitePage() {
  return (
    <PageShell label="Exit" icon="/assets/newsletter/icon-monthly-note.svg" title="Exit without the website" lead={exitGuideLead}>
      <div className="border-t dashes-x dash-line-dashed pt-8">
        {exitGuideQuotes.map((q) => (
          <blockquote key={q.text} className="pb-4 text-body-m text-ink">
            &ldquo;{q.text}&rdquo; <span className="text-muted">({q.source})</span>
          </blockquote>
        ))}
      </div>
      {exitGuide.map((s) => (
        <section key={s.title} className="border-t dashes-x dash-line-dashed pt-8 pb-8">
          <h2 className="text-h3 text-ink to-laptop:text-h3-md">{s.title}</h2>
          {s.paragraphs.map((p) => (
            <p key={p} className="pt-4 text-body-m text-muted">{p}</p>
          ))}
          {s.code?.map((c) => (
            <p key={c} className="pt-3 text-body-m">
              <code className="rounded bg-surface px-1 text-[0.9em] break-all">{c}</code>
            </p>
          ))}
        </section>
      ))}
    </PageShell>
  );
}
