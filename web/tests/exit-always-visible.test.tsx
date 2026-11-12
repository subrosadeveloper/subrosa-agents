import { describe, it, expect } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { ROUTES, mocks, renderAt } from "./util";

describe("R2 the exit link is in the header on every route and state", () => {
  for (const [name, state] of Object.entries(mocks)) for (const route of ROUTES) {
    it(`${route} (${name})`, () => {
      const { container } = renderAt(route, state);
      const link = container.querySelector("header a.exit-link") as HTMLAnchorElement;
      expect(link).toBeTruthy();
      expect(link.getAttribute("href")).toBe("/exit");
      expect(screen.getAllByRole("link", { name: /exit and revoke/i }).length).toBeGreaterThan(0);
      cleanup();
    });
  }
  it("exit button is enabled in every state", () => {
    for (const state of Object.values(mocks)) {
      renderAt("/exit", state);
      expect(screen.getByRole("button", { name: "Withdraw everything and revoke" })).toBeEnabled();
      cleanup();
    }
  });
});
