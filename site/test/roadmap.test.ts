// Roadmap data, changelog parsing and the "no badge on a failed fetch" rule. Run: bun test (from site/).
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { fetchReleased, releasedUpdates, roadmap, slotLabel, updatesByDay } from "@/lib/roadmap";

const HERE = import.meta.dir;
const realChangelog = readFileSync(path.join(HERE, "fixtures/public-changelog-2026-11-28.md"), "utf8");
const total = roadmap.updates.length;

const respond = (body: string, status = 200) =>
  (async () => new Response(body, { status })) as unknown as typeof fetch;

describe("roadmap data", () => {
  test("72 updates, slots 1..72 in order, 24 a day, slot N at launch + (N - 1) h", () => {
    expect(total).toBe(72);
    roadmap.updates.forEach((u, i) => {
      expect(u.n).toBe(i + 1);
      expect(u.hours).toBe(i);
      expect(u.day).toBe(Math.floor(i / 24) + 1);
      expect(u.title.length).toBeGreaterThan(0);
      expect(u.line.length).toBeGreaterThan(0);
    });
    expect(updatesByDay(roadmap.updates).map((d) => d.length)).toEqual([24, 24, 24]);
  });

  test("LIVE state comes from the public repo, which is set", () => {
    expect(roadmap.publicRepo).toBe("subrosadeveloper/subrosa-agents");
    expect(roadmap.changelogUrl).toBe("https://raw.githubusercontent.com/subrosadeveloper/subrosa-agents/main/CHANGELOG.md");
  });

  test("no absolute dates or clock times anywhere in the data shown", () => {
    const shown = JSON.stringify({ u: roadmap.updates, l: roadmap.later });
    expect(shown).not.toMatch(/20\d\d-\d\d-\d\d|\b\d{1,2}:\d\d\b|UTC/);
    expect(slotLabel(0)).toBe("Launch + 0 h");
    expect(slotLabel(71)).toBe("Launch + 71 h");
  });

  test("timelocked items say launch + N days, never at launch", () => {
    expect(roadmap.later.length).toBeGreaterThan(0);
    for (const l of roadmap.later) {
      expect(l.timing).toMatch(/^Launch \+ \d+ days/);
      expect(`${l.title} ${l.line} ${l.timing}`.toLowerCase()).not.toContain("at launch");
    }
  });

  test("D80: spot is never shown as on at launch, and no item offers plain-language rules", () => {
    const spot = roadmap.later.filter((l) => /spot|swap/i.test(`${l.title} ${l.line}`));
    expect(spot.length).toBeGreaterThan(0);
    for (const l of spot) {
      expect(l.line).toMatch(/switched off/i);
      expect(l.line).toMatch(/price source/i);
    }
    const shown = JSON.stringify({ u: roadmap.updates, l: roadmap.later });
    expect(shown).not.toMatch(/plain[- ]language/i);
  });

  test("D86: the service note says enclave changes follow the 6-hourly upgrade", () => {
    expect(roadmap.serviceNote).toMatch(/every 6 hours/);
  });

  test("copy rules: no banned words", () => {
    const shown = JSON.stringify({
      u: roadmap.updates.map(({ area, title, line }) => [area, title, line]),
      l: roadmap.later,
      s: roadmap.serviceNote,
    });
    expect(shown).not.toMatch(/\b(anonymous|invisible|unhackable|live|mainnet|audited|overdrive|apy|yield|profit|guaranteed|returns?)\b/i);
  });
});

describe("changelog parsing", () => {
  test("the real public CHANGELOG.md (2026-11-28) lists no update: nothing is released", () => {
    expect(releasedUpdates(realChangelog, total).size).toBe(0);
  });

  test("an entry appended to the real changelog flips exactly that badge", () => {
    const withEntries = realChangelog.replace(
      "## Unreleased",
      "## Update 2: Hyperliquid replies are checked\nNotes.\n\n- Update 13: Hyperliquid allow-list\n\n## Unreleased",
    );
    expect([...releasedUpdates(withEntries, total)].sort((a, b) => a - b)).toEqual([2, 13]);
  });

  test("a mention in a sentence, an out-of-range number or a longer number does not count", () => {
    const s = "Update 3 is next.\n## Update 99: nope\n### Update 120: nope\n- the Update 5: inline\n## Updates 6\n### Update 7\n";
    expect([...releasedUpdates(s, total)]).toEqual([7]);
  });
});

describe("fetch", () => {
  test("a good fetch returns the released set", async () => {
    expect(await fetchReleased(total, respond(`# Changelog\n\n## Update 1: x\n`))).toEqual(new Set([1]));
  });

  test("a failed fetch, a 404, or a non-changelog body gives null (no badges at all)", async () => {
    const boom = (async () => {
      throw new TypeError("blocked by CSP");
    }) as unknown as typeof fetch;
    expect(await fetchReleased(total, boom)).toBeNull();
    expect(await fetchReleased(total, respond("## Update 1: x", 404))).toBeNull();
    expect(await fetchReleased(total, respond("<html>captive portal ## Update 1: x</html>"))).toBeNull();
  });
});

describe("Content-Security-Policy", () => {
  test("no CSP blocks the changelog fetch (if one is added, connect-src must allow raw.githubusercontent.com)", () => {
    const files = ["next.config.ts", "vercel.json", "src/app/layout.tsx"].map((f) => path.join(HERE, "..", f));
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      if (/Content-Security-Policy/i.test(text)) {
        const csp = /connect-src[^;"]*/i.exec(text)?.[0] ?? "";
        expect(csp).toContain("raw.githubusercontent.com");
      }
    }
  });
});

const BUILT = path.join(HERE, "..", "out", "roadmap", "index.html");
describe.skipIf(!existsSync(BUILT))("production build (out/roadmap/index.html)", () => {
  const html = existsSync(BUILT) ? readFileSync(BUILT, "utf8") : "";
  test("the page is in the static export with all 72 updates", () => {
    for (let n = 1; n <= total; n++) expect(html).toContain(`data-update="${n}"`);
    expect(html).toContain("Day 3");
    expect(html).toContain("Launch + 71 h");
    expect(html).toContain("data-service-note");
    expect(html).toContain("every 6 hours");
  });
  test("the static HTML (no JS, or before the fetch) shows no Released badge", () => {
    expect(html).not.toContain('data-badge="released"');
    expect(html).toContain('data-roadmap-state="unchecked"');
  });
  test("the bundle's sitemap and home page ship verbatim: no link to the extra /roadmap/ route", () => {
    expect(readFileSync(path.join(HERE, "..", "out", "sitemap.xml"), "utf8")).not.toContain("/roadmap/");
    expect(readFileSync(path.join(HERE, "..", "out", "index.html"), "utf8")).not.toContain('href="/roadmap/"');
  });
});
