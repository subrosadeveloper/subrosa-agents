import type { NextConfig } from "next";
import path from "node:path";

// The dashboard wiring reads these by their full static names (the same names the old Vite app used on Vercel).
// Each one is inlined into the client bundle: service base URLs and public ids only, never a key.
const PUBLIC_ENV = ["VITE_ENCLAVE_URL", "VITE_RELAYER_URL", "VITE_STATEMENTS_URL", "VITE_RPC_URL", "VITE_HL_API", "VITE_HL_NETWORK", "VITE_WC_PROJECT_ID"] as const;
const env = Object.fromEntries(PUBLIC_ENV.map((k) => [k, process.env[k] ?? ""]));
// The sdk sits outside site/ and has no node_modules of its own on Vercel: its viem imports fall back to this package's copy.
const own = (p: string) => path.resolve(process.cwd(), "node_modules", p);

const nextConfig: NextConfig = {
  output: "export",
  trailingSlash: true,
  // Drop the `X-Powered-By: Next.js` response header.
  poweredByHeader: false,
  env,
  experimental: { externalDir: true },
  webpack: (config) => {
    // a fallback lookup, not an alias: packages that bring their own nested copies keep them
    config.resolve.modules = [...(config.resolve.modules ?? ["node_modules"]), own("")];
    return config;
  },

  compiler: {
    // Strip `console.*` from production bundles, keeping error/warn for
    // monitoring. Left on in dev so logs stay available.
    removeConsole:
      process.env.NODE_ENV === "production"
        ? { exclude: ["error", "warn"] }
        : false,
  },

  images: {
    unoptimized: true,
    // Modern formats — smaller than JPEG/PNG; the browser picks what it supports.
    formats: ["image/avif", "image/webp"],
    // Breakpoints `next/image` uses to build `srcset`. `deviceSizes` covers
    // full-width images (aligned with the adaptive-grid breakpoints + retina);
    // `imageSizes` covers smaller, fixed-width images and icons.
    deviceSizes: [360, 640, 768, 1024, 1280, 1440, 1920, 2560],
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384],
  },

  // Browser source maps only for a profiling build (`QA_SOURCEMAPS=1 yarn build`),
  // so `tools/qa/profile.mjs` can name the source file behind a long task.
  // Never on a normal build — they would ship the source to every visitor.
  productionBrowserSourceMaps: process.env.QA_SOURCEMAPS === "1",

  // React Compiler (automatic memoisation) is an opt-in performance win.
  // It requires the `babel-plugin-react-compiler` dev dependency and routes
  // the build through Babel — enable once installed:
  // reactCompiler: true,
};

export default nextConfig;
