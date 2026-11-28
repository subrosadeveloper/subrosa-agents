// Fork profile for the demo videos (app/scripts/videos/record.sh): the real app, built for production, reading its contract
// addresses from the local fork's deployment (VIDEO_CONTRACTS, written by app/scripts/videos/profile.ts) instead of
// src/generated/contracts.json. Nothing else differs from the shipped build.
import { defineConfig, mergeConfig } from "vite";
import base from "../vite.config";

const profile = process.env.VIDEO_CONTRACTS;
if (!profile) throw new Error("VIDEO_CONTRACTS is not set (run app/scripts/videos/record.sh)");

export default mergeConfig(base, defineConfig({
  resolve: { alias: [{ find: /^.*\/generated\/contracts\.json$/, replacement: profile }] },
}));
