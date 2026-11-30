// The app pages are a separate build behind /app.html: every site link to them is a plain anchor (full page load).
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SiteLink, isAppPath } from "../../src/lib/app-link";

describe("links to the app pages", () => {
  it("knows the nine app routes and nothing else", () => {
    for (const p of ["/dashboard", "/dashboard/", "/connect", "/accounts/", "/agents", "/mandate", "/fund", "/statements", "/status", "/exit?x=1"]) expect(isAppPath(p), p).toBe(true);
    for (const p of ["/", "/changelog", "/roadmap/", "/contracts", "/dashboards", "/exit-without-website"]) expect(isAppPath(p), p).toBe(false);
  });
  it("renders a plain anchor for an app path", () => {
    const { container } = render(<SiteLink href="/dashboard" className="x">Open</SiteLink>);
    const a = container.querySelector("a")!;
    expect(a.getAttribute("href")).toBe("/dashboard");
    expect(a.className).toBe("x");
  });
});
