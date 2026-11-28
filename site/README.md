# Subrosa landing site

The public home page in front of the Subrosa web app. It is a static Next.js export: plain HTML, CSS, JS and
images, with no server, no cookies, no analytics and no third-party scripts. Every "Open the app" link goes to the
web app (`NEXT_PUBLIC_APP_URL`).

## Build

Needs Node 20.19 or newer (`.nvmrc` pins 24.16.0).

```sh
cd site
npm ci --ignore-scripts
NEXT_PUBLIC_SITE_URL=https://your-domain npm run build
```

The site is written to `site/out/`. Preview it with any static server, for example
`npx serve out` or `python3 -m http.server 8080 -d out`.

`npm run dev` starts the dev server on localhost (no env vars needed).

## Environment variables (read at build time)

| Name | Required | What it does |
|---|---|---|
| `NEXT_PUBLIC_SITE_URL` | Yes, for a production build | The site's public origin, no trailing slash (`https://your-domain`). Used for the canonical URL, Open Graph tags, `sitemap.xml`, `robots.txt` and JSON-LD. A production build without it fails, unless it runs on Vercel, where the project's production domain is used. There is no other fallback. |
| `NEXT_PUBLIC_APP_URL` | No | Where "Open the app" links point. A path (`/app`, the default) when the app is served from the same host, or a full URL (`https://app.your-domain`). |

## Deploy

Upload `out/` to any static host (Cloudflare Pages, Firebase Hosting, S3 and CloudFront, Netlify, nginx).
The build uses `trailingSlash`, so pages are `index.html` files in folders and `404.html` is the not-found page.
Turn on gzip or brotli on the host: the page is about 400 KB compressed and over 1.5 MB without compression.

Vercel is optional: import the repo, set the root directory to `site`, the install command to
`npm ci --ignore-scripts`, and set `NEXT_PUBLIC_SITE_URL` and `NEXT_PUBLIC_APP_URL` in the project settings.

If the app is served from the same host under `/app`, route `/app/*` to the app's build before the landing site.

## Checks

`.github/scripts/ci-local.sh` runs the `site-build` step (frozen install without install scripts, then the static build).

## Licences

Code: `LICENSE.md` (Unlicense, from the design bundle). Fonts: Funnel Display, SIL Open Font License 1.1, see
`public/fonts/OFL.txt`.
