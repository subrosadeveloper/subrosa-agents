import type { Metadata } from "next";
import { Fragment } from "react";

import { readChangelog, splitCode, type ChangelogBlock } from "@/lib/changelog";
import { generateMetadata } from "@/utils/seo/generate-page-metadata";
import { PageShell } from "@/views/page-shell";

export const dynamic = "force-static";

export const metadata: Metadata = generateMetadata({
  title: "Changelog",
  description: "Every change to Subrosa, from the CHANGELOG.md in the source repository.",
  url: "/changelog/",
});

const Inline = ({ text }: { text: string }) => (
  <>
    {splitCode(text).map((part, i) =>
      i % 2 ? (
        <code key={i} className="rounded bg-surface px-1 text-[0.9em] break-words">{part}</code>
      ) : (
        <Fragment key={i}>{part}</Fragment>
      ),
    )}
  </>
);

const Block = ({ block }: { block: ChangelogBlock }) => {
  switch (block.kind) {
    case "h1":
      // The page has its own H1; the file's title is not repeated.
      return null;
    case "h2":
      return <h2 className="border-t dashes-x dash-line-dashed pt-8 mt-12 first:mt-0 text-h3 text-ink to-laptop:text-h3-md"><Inline text={block.text} /></h2>;
    case "h3":
      return <h3 className="pt-8 text-title-l text-ink to-laptop:text-title-l-md"><Inline text={block.text} /></h3>;
    case "p":
      return <p className="pt-4 text-body-m text-muted"><Inline text={block.text} /></p>;
    case "ul":
      return (
        <ul className="flex list-disc flex-col gap-3 pt-4 pl-5 text-body-m text-muted">
          {block.items.map((item, i) => <li key={i}><Inline text={item} /></li>)}
        </ul>
      );
  }
};

export default function ChangelogPage() {
  const blocks = readChangelog();
  return (
    <PageShell
      label="Changelog"
      icon="/assets/newsletter/icon-monthly-note.svg"
      title="Changelog"
      lead="Every change to Subrosa, newest first. This page is built from the CHANGELOG.md file in the source repository."
    >
      <div className="break-words">
        {blocks.map((block, i) => <Block key={i} block={block} />)}
      </div>
    </PageShell>
  );
}
