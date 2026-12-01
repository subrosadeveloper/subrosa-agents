import data from "@/data/roadmap.json";

/**
 * The roadmap, generated from the release queue and each update's notes (never edited by hand; see
 * src/data/roadmap.json "source"). Slot N goes out at launch + (N - 1) hours, 24 a day. The launch time is not
 * public yet, so the page shows only "launch + N h". Released state is NEVER derived from the clock: an update
 * counts as released only when the public CHANGELOG.md lists it (a held update would otherwise look released).
 */
export interface RoadmapUpdate {
  n: number;
  day: number;
  hours: number;
  area: string;
  title: string;
  line: string;
  kind: "feature" | "fix";
  releaseTitle: string;
}

export interface RoadmapLater {
  title: string;
  line: string;
  timing: string;
}

export interface Roadmap {
  publicRepo: string;
  changelogUrl: string;
  slotMinutes: number;
  days: number;
  updates: RoadmapUpdate[];
  later: RoadmapLater[];
  /** D86: enclave code changes take effect at the next 6-hourly enclave upgrade, not at the update's own slot. */
  serviceNote: string;
}

export const roadmap = data as Roadmap;

export const CHANGELOG_URL = roadmap.changelogUrl;

/** "Launch + 13 h". Never an absolute date or time. */
export const slotLabel = (hours: number): string => `Launch + ${hours} h`;

export const updatesByDay = (updates: RoadmapUpdate[]): RoadmapUpdate[][] => {
  const days: RoadmapUpdate[][] = [];
  for (const u of updates) (days[u.day - 1] ??= []).push(u);
  return days;
};

/**
 * Update numbers the changelog lists as released. An entry is a heading or a list item that starts with
 * "Update N" followed by ":" or "." or the end of the line, the same "Update N: <title>" the GitHub Release uses:
 *   ## Update 12: Holiday tables fail closed
 *   - Update 12: Holiday tables fail closed
 * "Update 12" inside a sentence does not count, and neither does "Update 120" for update 12.
 */
export function releasedUpdates(changelog: string, total: number): Set<number> {
  const out = new Set<number>();
  const re = /^(?:#{2,4}[ \t]+|[-*][ \t]+)Update[ \t]+(\d{1,3})(?=[:.]|[ \t]*$)/gim;
  for (const m of changelog.matchAll(re)) {
    const n = Number(m[1]);
    if (n >= 1 && n <= total) out.add(n);
  }
  return out;
}

/** Fetches the public changelog. Any failure (network, CSP, non-200, empty body) gives null: no badges at all. */
export async function fetchReleased(
  total: number,
  fetchImpl: typeof fetch = fetch,
  url: string = CHANGELOG_URL,
): Promise<Set<number> | null> {
  try {
    const res = await fetchImpl(url, { cache: "no-store" });
    if (!res.ok) return null;
    const text = await res.text();
    if (!/^#\s*Changelog/im.test(text)) return null;
    return releasedUpdates(text, total);
  } catch {
    return null;
  }
}
