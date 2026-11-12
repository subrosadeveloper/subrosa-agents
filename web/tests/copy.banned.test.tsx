import { describe, it, expect } from "vitest";
import { cleanup } from "@testing-library/react";
import { BANNED } from "../src/copy";
import { ROUTES, mocks, renderAt, allStrings } from "./util";

describe("R1 copy: no banned wording on any route with any mock", () => {
  for (const [name, state] of Object.entries(mocks)) {
    for (const route of ROUTES) {
      it(`${route} (${name})`, () => {
        const { container } = renderAt(route, state);
        const text = allStrings(container);
        for (const re of BANNED) expect(text, `${re} on ${route}/${name}`).not.toMatch(re);
        cleanup();
      });
    }
  }
});
