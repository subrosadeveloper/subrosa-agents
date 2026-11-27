// 📖 Docs: obsidian/frontend/seo-metadata.md

/**
 * Site-wide configuration — the single source of truth for SEO.
 *
 * Consumed by the metadata generator, `manifest.ts`, `robots.ts`,
 * `sitemap.ts`, and the JSON-LD helper. **Server-only**: it reads the server
 * env (and so `zod`) — a client component that imports it ships ~69 KB gz of
 * zod to every visitor. Client code that needs the brand name gets it as a prop
 * or from a plain constants module.
 *
 * ⚠️ Every `TODO:` value below is a placeholder. They render loudly in dev (the
 * tab title says TODO), warn on every build, and **fail a Vercel production
 * build** — production sites measured with the old quiet placeholders shipped
 * "New Project" as their title, OG card and JSON-LD name, and Lighthouse still
 * scored SEO 100 because a title *existed*.
 */
import { getServerEnv, publicEnv } from "@/env";

const TODO = "TODO:";

const serverEnv = getServerEnv();

/**
 * Vercel's production domain, read at build time — the fallback when a deploy
 * doesn't set `NEXT_PUBLIC_SITE_URL`. Without it, sites that never set the
 * variable served `http://localhost:3000` as canonical, og:url, og:image and
 * every sitemap `<loc>` (11 of 12 live deploys checked).
 */
const vercelProduction = serverEnv.VERCEL_PROJECT_PRODUCTION_URL;

/**
 * The public origin. `NEXT_PUBLIC_SITE_URL` first, then the Vercel production
 * domain when built on Vercel. A production build with neither fails: the site
 * never falls back to a guessed or third-party domain. `next dev` uses localhost.
 */
function resolveSiteUrl(): string {
  const explicit = publicEnv.NEXT_PUBLIC_SITE_URL;
  if (explicit) return explicit.replace(/\/+$/, "");
  if (vercelProduction) return `https://${vercelProduction}`;
  if (process.env.NODE_ENV !== "production") return "http://localhost:3000";
  throw new Error(
    "NEXT_PUBLIC_SITE_URL is not set. Set it to the site's public origin (for example https://your-domain) before `npm run build`.",
  );
}

export const siteConfig = {
  /** The brand, exactly as the logo writes it. */
  name: "Subrosa Agents",
  /**
   * The home page's `<title>`: the brand + what it is, ≤ 60 characters
   * ("Acme — Industrial design studio"). Sub-pages use `%s · <name>`.
   */
  title: "Subrosa Agents — Private AI for public markets",
  /** 120–160 characters, from the site's own copy (the hero's lead line). */
  description:
    "Private AI agents for Hyperliquid perps and HIP-3 RWA markets, native to Elysium. Set your mandate and stay in control.",
  /** 5–8 phrases from the copy. */
  keywords: [
    "private AI agents",
    "Hyperliquid",
    "Elysium",
    "HIP-3 RWA perps",
    "HyperCore",
    "private trading",
    "non-custodial trading",
  ] as string[],
  /**
   * Public origin, no trailing slash. Drives canonical URLs, OG tags, the
   * sitemap, robots.txt and JSON-LD. `NEXT_PUBLIC_SITE_URL` (set it for a
   * custom domain) → Vercel's production domain → localhost. `origin-sync.ts`
   * fixes JS-running readers on any other host.
   */
  url: resolveSiteUrl(),
  /** Default Open Graph / Twitter share image (path under `public/`), 1200×630. */
  ogImage: "/open-graph.png",
  /** Describes the share image for screen readers and when it fails to load. */
  ogImageAlt:
    "Subrosa Agents — private AI for public markets",
  /**
   * The site's real X/Twitter handle (`"@acme"`), or `undefined` — the
   * generator then omits the tags. Never invent one: it tags a stranger.
   */
  twitterHandle: undefined as string | undefined,
  /** Author / creator / publisher — the brand, not the agency. */
  author: "Subrosa Agents",
  /** Browser theme-color (address bar / PWA) — the brand's ground. */
  themeColor: "#141414", // the top of the hero gradient — the address bar sits on it
  /** The manifest and the PWA splash background. */
  backgroundColor: "#1f1f1f", // brand ink — the PWA splash and the icon tile
  locale: "en_US",
};

/** The fields still holding a `TODO:` placeholder. */
const unset = Object.entries(siteConfig)
  .filter(([, value]) => typeof value === "string" && value.startsWith(TODO))
  .map(([key]) => key);

if (unset.length > 0) {
  const message = `siteConfig has placeholder values: ${unset.join(", ")} — set them in src/lib/site.ts`;
  if (serverEnv.VERCEL_ENV === "production") throw new Error(message);
  const flagged = globalThis as { __siteConfigWarned?: boolean };
  if (!flagged.__siteConfigWarned) {
    flagged.__siteConfigWarned = true;
    console.warn(`⚠ ${message}`);
  }
}
