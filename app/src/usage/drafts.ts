// Saves the usage report's drafts (markdown and Telegram text) to files. The only writer in the usage module: it
// writes local files and nothing else; the Telegram text is a draft for a person to post, never sent from here.
import fs from "node:fs";
import path from "node:path";

export function saveDrafts(drafts: { file: string; text: string }[]): string[] {
  const saved: string[] = [];
  for (const d of drafts) {
    fs.mkdirSync(path.dirname(d.file), { recursive: true });
    fs.writeFileSync(d.file, d.text);
    saved.push(d.file);
  }
  return saved;
}
