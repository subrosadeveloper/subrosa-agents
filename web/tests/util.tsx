import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { App, ROUTES } from "../src/App";
import { mocks } from "../src/mocks";
import type { AppState } from "../src/types";

export { ROUTES, mocks };
export function renderAt(path: string, state: AppState) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App state={state} />
    </MemoryRouter>,
  );
}
/** All visible text plus accessible attributes (aria-label, title, alt, placeholder, href text) of the container. */
export function allStrings(root: HTMLElement): string {
  const out: string[] = [root.textContent ?? ""];
  root.querySelectorAll("[aria-label],[title],[alt],[placeholder]").forEach((el) => {
    for (const a of ["aria-label", "title", "alt", "placeholder"]) { const v = el.getAttribute(a); if (v) out.push(v); }
  });
  return out.join("\n");
}
