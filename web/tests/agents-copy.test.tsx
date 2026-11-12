import { describe, it, expect } from "vitest";
import { screen } from "@testing-library/react";
import { mocks, renderAt } from "./util";

describe("R4 agent keys page", () => {
  it("says plainly what a key cannot do and shows the expiry date", () => {
    const { container } = renderAt("/agents", mocks.connected);
    const t = container.textContent!;
    expect(t).toMatch(/cannot:.*Withdraw, send, transfer/);
    expect(t).toMatch(/Expiry: 2026-11-23/);
  });
  it("an expired key only offers to approve a new key", () => {
    renderAt("/agents", mocks.expiredKey);
    expect(screen.getByRole("button", { name: "Approve a new key" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Approve key" })).toBeNull(); // Arcus has an active key, HL is expired
  });
  it("with no key the plain approve button shows", () => {
    renderAt("/agents", mocks.noKeys);
    expect(screen.getAllByRole("button", { name: "Approve key" })).toHaveLength(2);
  });
});
