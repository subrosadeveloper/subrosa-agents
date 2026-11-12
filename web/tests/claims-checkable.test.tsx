import { describe, it, expect } from "vitest";
import { renderAt, mocks } from "./util";
import { CLAIMS } from "../src/pages/Home";

describe("R10 each public claim on Home has a how-to-check link", () => {
  it("lists the claims and asserts a link in each", () => {
    const { container } = renderAt("/", mocks.connected);
    const items = Array.from(container.querySelectorAll("li[data-claim]"));
    expect(items.map((i) => i.getAttribute("data-claim")).sort()).toEqual(CLAIMS.map((c) => c.id).sort());
    expect(CLAIMS.length).toBeGreaterThanOrEqual(4);
    for (const li of items) {
      const a = li.querySelector("a");
      expect(a, li.textContent ?? "").toBeTruthy();
      expect(a!.textContent).toBe("How to check");
      const href = a!.getAttribute("href")!;
      if (href.startsWith("#")) expect(container.querySelector(href), href).toBeTruthy();
    }
  });
});
