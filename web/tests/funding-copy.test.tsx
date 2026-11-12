import { describe, it, expect } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import { mocks, renderAt } from "./util";

describe("R7 funding page", () => {
  it("never asks for or shows a key or the derive signature", () => {
    const { container } = renderAt("/fund", mocks.connected);
    const t = container.textContent!;
    expect(t).not.toMatch(/0x[0-9a-fA-F]{64}/);
    expect(t).not.toMatch(/seed phrase|recovery phrase|paste your (private )?key|enter your (private )?key/i);
    expect(container.querySelector('input[type="password"]')).toBeNull();
    expect(container.querySelectorAll("input[type=text],input:not([type])").length).toBe(1); // the total only
  });
  it("labels the direct deposit mode with its trade-off", () => {
    const { container } = renderAt("/fund", mocks.connected);
    expect(container.textContent).toMatch(/Direct deposit \(less private\)/);
    expect(container.textContent).toMatch(/linked on chain/);
    fireEvent.click(screen.getByLabelText(/less private direct deposit/));
    expect(screen.getByRole("note")).toHaveTextContent(/Less private: direct deposit/);
    expect(screen.getByRole("note")).toHaveTextContent(/links the two addresses publicly/);
  });
  it("mentions Railgun, LI.FI and the 7 day slow route", () => {
    const { container } = renderAt("/fund", mocks.connected);
    expect(container.textContent).toMatch(/Railgun/);
    expect(container.textContent).toMatch(/LI\.FI/);
    expect(container.textContent).toMatch(/about 7 days/);
  });
});
