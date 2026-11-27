/**
 * Where every "Open the app" link goes: the Subrosa web app (wallet, fund,
 * mandate, statements, exit). A path such as "/app" or a full URL. Read at
 * build time and inlined, so this module stays free of zod and safe to import
 * from client code.
 */
export const APP_URL: string = process.env.NEXT_PUBLIC_APP_URL || "/app";

/**
 * True for links that stay on this landing site ("/", "#x", "/#x"). Anything
 * else (the app, other hosts) is a plain <a>, so Next never tries to prefetch
 * or client-route into a page this static export does not contain.
 */
export const isSiteHref = (href: string): boolean =>
  href === "/" || href.startsWith("#") || href.startsWith("/#");
