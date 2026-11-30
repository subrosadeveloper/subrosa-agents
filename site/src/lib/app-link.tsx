// The app pages (/dashboard, /connect, ...) are the separate glass workspace build (../web), served from /app.html by
// vercel.json. They are not Next routes, so links to them must be full page loads: a Next soft navigation would fetch an
// RSC payload that does not exist and stay on the page.
import Link from "next/link";
import type { ComponentProps } from "react";

const APP = /^\/(dashboard|connect|accounts|agents|mandate|fund|statements|status|exit)(\/|$|[?#])/;
export const isAppPath = (href: string) => APP.test(href);

export function SiteLink({ href, ...rest }: Omit<ComponentProps<typeof Link>, "href"> & { href: string }) {
  if (isAppPath(href)) {
    const { prefetch: _p, replace: _r, scroll: _s, shallow: _sh, passHref: _ph, legacyBehavior: _l, locale: _lo, ...a } = rest as ComponentProps<typeof Link>;
    return <a href={href} {...(a as ComponentProps<"a">)} />;
  }
  return <Link href={href} {...rest} />;
}
