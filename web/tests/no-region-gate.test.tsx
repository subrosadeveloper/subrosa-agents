// D67: no country is blocked. No page shows a region notice, and the new-risk actions are not disabled by one.
import { describe, it, expect } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { mocks, renderAt } from "./util";

describe("D67 no region gate", () => {
  for (const route of ["/", "/connect", "/agents", "/mandate", "/fund", "/exit", "/statements", "/status"]) {
    it(`${route} shows no region notice`, () => {
      renderAt(route, route === "/connect" ? mocks.newUser : mocks.connected);
      expect(screen.queryByText(/region|country|jurisdiction/i)).toBeNull();
      cleanup();
    });
  }
  it("/connect is usable for a new account", () => {
    renderAt("/connect", mocks.newUser);
    for (const b of screen.getAllByRole("button")) expect(b).toBeEnabled();
    cleanup();
  });
});
