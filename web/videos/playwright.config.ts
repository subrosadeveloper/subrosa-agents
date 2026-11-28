// Demo video recordings (app/scripts/videos/record.sh starts the fork, the services and the preview server first).
// Desktop: 1920x1080 recorded by Playwright. Phone: a real mobile context (390 CSS px at 3x, touch), recorded with a
// device-pixel screencast, never a crop of the desktop.
import { defineConfig } from "@playwright/test";

const base = process.env.VIDEO_BASE_URL;
if (!base) throw new Error("VIDEO_BASE_URL is not set (run app/scripts/videos/record.sh)");

export default defineConfig({
  testDir: ".",
  testMatch: "**/*.video.ts",
  workers: 1,
  timeout: 10 * 60_000,
  outputDir: `${process.env.VIDEO_RAW_DIR ?? "/tmp"}/results`,
  reporter: [["line"]],
  use: { baseURL: base },
  projects: [
    { name: "desktop", grep: process.env.VIDEO_ONLY ? new RegExp(process.env.VIDEO_ONLY) : undefined },
    { name: "phone", grep: process.env.VIDEO_ONLY ? new RegExp(process.env.VIDEO_ONLY) : undefined },
  ],
});
