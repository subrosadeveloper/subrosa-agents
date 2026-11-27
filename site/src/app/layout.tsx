import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";

import {
  generateMetadata,
  generateViewport,
} from "@/utils/seo/generate-page-metadata";
import { getSiteStructuredData } from "@/utils/seo/structured-data";

import { originSyncScript } from "@/components/common/origin-sync";
import { ReducedMotion } from "@/components/common/reduced-motion";
import { Preloader, PreloaderCover } from "@/components/common/preloader/preloader";
import { PRELOADER_FLAG_SCRIPT } from "@/components/common/preloader/preloader-flag";
import { dashboard } from "@/data/mocks/home";
import { ScrollLayout } from "@/layouts/scroll-layout";
import { siteConfig } from "@/lib/site";

import "@/app/globals.css";

const funnelDisplay = localFont({
  variable: "--font-funnel",
  src: [
    { path: "../../public/fonts/funnel-300.ttf", weight: "300" },
    { path: "../../public/fonts/funnel-400.ttf", weight: "400" },
    { path: "../../public/fonts/funnel-500.ttf", weight: "500" },
  ],
  display: "swap",
});

export const metadata: Metadata = generateMetadata();
export const viewport: Viewport = generateViewport();

/**
 * The root layout. Keep it static: nothing here (or in any page) may read
 * `headers()` / `cookies()` — that renders every route per request.
 *
 * No cookie banner: the site sets no cookies, stores nothing in the browser
 * and loads no analytics or third-party scripts.
 *
 * There is deliberately no `app/loading.tsx`: even one that returns `null`
 * wraps the page in a Suspense boundary, and the server then streams the whole
 * page inside `<div hidden>` — crawlers that don't run JS (most AI crawlers)
 * read a page whose content is hidden. Add a loading state per route, only
 * with a real skeleton.
 */
export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang={siteConfig.locale.split("_")[0]} suppressHydrationWarning>
      <body className={`${funnelDisplay.variable} font-sans antialiased`}>
        {/* First visit of the session: shows the preloader cover before the first paint. */}
        <script dangerouslySetInnerHTML={{ __html: PRELOADER_FLAG_SCRIPT }} />
        <PreloaderCover />
        {/* Canonical + share URLs follow the origin serving the page. */}
        <script
          dangerouslySetInnerHTML={{ __html: originSyncScript(siteConfig.url) }}
        />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify(getSiteStructuredData()),
          }}
        />
        <ScrollLayout>
          <ReducedMotion />
          {children}
          <Preloader balance={dashboard.balance} balanceLabel={dashboard.balanceLabel} />
        </ScrollLayout>
      </body>
    </html>
  );
}
