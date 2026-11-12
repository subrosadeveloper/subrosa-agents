import { describe, it, expect } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { mocks, renderAt } from "./util";

describe("R3 region closed", () => {
  for (const route of ["/agents", "/mandate", "/fund"]) {
    it(`${route} shows the closed notice and disables actions`, () => {
      renderAt(route, mocks.regionClosed);
      expect(screen.getAllByText(/Not available in your region/).length).toBeGreaterThan(0);
      for (const b of screen.queryAllByRole("button", { name: /approve|save/i })) expect(b).toBeDisabled();
      cleanup();
    });
  }
  it("/connect closed for a new account only", () => {
    renderAt("/connect", { ...mocks.newUser, region: "closed" });
    expect(screen.getAllByText(/Not available in your region/).length).toBeGreaterThan(0);
    // RC20: the notice shows, but connect stays usable: it is the only way to derive and run the exit
    for (const b of screen.getAllByRole("button")) expect(b).toBeEnabled();
    cleanup();
    renderAt("/connect", mocks.regionClosed);
    expect(screen.queryByText(/Not available in your region/)).toBeNull();
    cleanup();
  });
  for (const route of ["/exit", "/statements", "/status"]) {
    it(`${route} stays usable`, () => {
      renderAt(route, mocks.regionClosed);
      expect(screen.queryByText(/Not available in your region/)).toBeNull();
      for (const b of screen.queryAllByRole("button")) expect(b).toBeEnabled();
      cleanup();
    });
  }
});
