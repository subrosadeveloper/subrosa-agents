import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * The repo's CHANGELOG.md, read at build time (server only; the export is static).
 * The parser covers what the file uses: `#`/`##`/`###` headings, paragraphs and
 * `- ` items with indented continuation lines. Inline code is split out later.
 */
export type ChangelogBlock =
  | { kind: "h1" | "h2" | "h3" | "p"; text: string }
  | { kind: "ul"; items: string[] };

export const CHANGELOG_PATH = path.join(process.cwd(), "..", "CHANGELOG.md");

export function parseChangelog(source: string): ChangelogBlock[] {
  const blocks: ChangelogBlock[] = [];
  let para: string[] = [];
  let items: string[] | null = null;
  const flush = () => {
    if (para.length) blocks.push({ kind: "p", text: para.join(" ") });
    if (items) blocks.push({ kind: "ul", items });
    para = [];
    items = null;
  };
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trimEnd();
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: `h${heading[1].length}` as "h1" | "h2" | "h3", text: heading[2] });
    } else if (line.trim() === "") {
      flush();
    } else if (/^- /.test(line)) {
      if (para.length) flush();
      (items ??= []).push(line.slice(2).trim());
    } else if (items && /^\s+\S/.test(line)) {
      items[items.length - 1] += ` ${line.trim()}`;
    } else {
      if (items) flush();
      para.push(line.trim());
    }
  }
  flush();
  return blocks;
}

export function readChangelog(): ChangelogBlock[] {
  return parseChangelog(readFileSync(CHANGELOG_PATH, "utf8"));
}

/** Splits `code` spans out of a line: odd indexes are code. */
export const splitCode = (text: string): string[] => text.split("`");
