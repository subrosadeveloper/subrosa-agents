import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup } from "@testing-library/react";
import { MARKET_WORDS } from "../src/copy";
import { ROUTES, mocks, renderAt, allStrings } from "./util";
import { vaultUsdc } from "../src/pages/Dashboard";

// Rendered with no live data: every venue request fails, as offline. The portfolio view then shows the user's zero
// balance as "$0.00" (a zero is not a market number), or the USDC the state's own vaults hold (the user's money, read on
// chain); those exact figures are the only dollar amounts allowed, and only on /dashboard, where every other figure
// comes from the venue at run time.
const ZERO_BALANCE = /\$0\.00(?![\d])/g;

describe("R9 no market numbers or performance claims", () => {
  beforeEach(() => { vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); })); });
  afterEach(() => { vi.unstubAllGlobals(); });
  for (const route of ROUTES) it(route, () => {
    for (const state of Object.values(mocks)) {
      const { container } = renderAt(route, state);
      let text = allStrings(container);
      if (route === "/dashboard") {
        const own = "$" + vaultUsdc(state).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        text = text.split(own).join("").replace(ZERO_BALANCE, "");
      }
      for (const re of MARKET_WORDS) expect(text, `${re} on ${route}`).not.toMatch(re);
      cleanup();
    }
  });
});
