import { describe, it, expect } from "vitest";
import { cleanup } from "@testing-library/react";
import { MARKET_WORDS } from "../src/copy";
import { ROUTES, mocks, renderAt, allStrings } from "./util";

describe("R9 no market numbers or performance claims", () => {
  for (const route of ROUTES) it(route, () => {
    for (const state of Object.values(mocks)) {
      const { container } = renderAt(route, state);
      const text = allStrings(container);
      for (const re of MARKET_WORDS) expect(text, `${re} on ${route}`).not.toMatch(re);
      cleanup();
    }
  });
});
