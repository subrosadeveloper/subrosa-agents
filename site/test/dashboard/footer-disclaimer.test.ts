// Overview §6 and the zip (src/data/mocks/home.ts:300): the footer disclaimer keeps the zip's region sentence word for word.
import { describe, expect, it } from "vitest";
import { footer } from "../../src/data/mocks/home";

describe("footer disclaimer", () => {
  it("is the zip's sentence, including the regions Subrosa is not offered in", () => {
    expect(footer.disclaimer).toBe("Trading involves risk. Positions and fills are public; identity privacy is not absolute. Not offered in the US, Canada, UK, Switzerland, UAE, Singapore or sanctioned regions.");
  });
});
