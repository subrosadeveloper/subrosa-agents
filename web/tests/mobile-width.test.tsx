import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { cleanup } from "@testing-library/react";
import { ROUTES, mocks, renderAt } from "./util";

// jsdom has no layout engine, so this checks the causes of sideways scroll; the build is also measured in a real
// browser by the acceptance notes in the handoff.
describe("R8 works at 360 px with no horizontal scroll", () => {
  const css = fs.readFileSync(path.resolve(__dirname, "../src/styles.css"), "utf8");
  it("viewport meta is set", () => {
    expect(fs.readFileSync(path.resolve(__dirname, "../index.html"), "utf8")).toMatch(/width=device-width, initial-scale=1/);
  });
  it("no fixed width or min-width above 360 px in the stylesheet", () => {
    for (const m of css.matchAll(/(?<![-\w])(min-width|width)\s*:\s*(\d+)px/g)) expect(Number(m[2])).toBeLessThanOrEqual(360);
  });
  it("long strings wrap and the page clips sideways overflow", () => {
    expect(css).toMatch(/overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/overflow-x:\s*hidden/);
    expect(css).toMatch(/flex-wrap:\s*wrap/);
  });
  for (const route of ROUTES) it(`no tables or fixed-size elements on ${route}`, () => {
    (window as unknown as { innerWidth: number }).innerWidth = 360;
    const { container } = renderAt(route, mocks.connected);
    expect(container.querySelector("table")).toBeNull();
    for (const el of Array.from(container.querySelectorAll("[style]"))) expect(el.getAttribute("style")).not.toMatch(/width:\s*\d{4,}px|width:\s*[4-9]\d\dpx/);
    cleanup();
  });
});
