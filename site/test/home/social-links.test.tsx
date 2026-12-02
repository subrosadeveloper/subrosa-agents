// The footer's social icons: GitHub links to the live public repo (a real href, so outsiders and the launch-visible
// check can follow it); X and Telegram have no handle yet and keep the "Coming soon" modal.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { footer } from "../../src/data/mocks/home";
import { SocialLinks } from "../../src/views/home/social-links";

const REPO = "https://github.com/subrosadeveloper/subrosa-agents";

afterEach(() => cleanup());

describe("footer social links", () => {
  it("GitHub is a link to the public repo", () => {
    render(<SocialLinks />);
    const gh = screen.getByRole("link", { name: "GitHub" });
    expect(gh.getAttribute("href")).toBe(REPO);
    expect(gh.closest(".social-links")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "GitHub" })).toBeNull();
  });

  it("X and Telegram stay Coming soon", () => {
    render(<SocialLinks />);
    for (const name of ["X", "Telegram"]) {
      fireEvent.click(screen.getByRole("button", { name }));
      expect(screen.getByRole("dialog").textContent).toContain("Coming soon.");
      fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    }
    expect(screen.queryByRole("link", { name: "X" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Telegram" })).toBeNull();
  });

  it("the footer data names the same repo", () => {
    expect(footer.social.find((s) => s.label === "GitHub")?.href).toBe(REPO);
    expect(footer.social.filter((s) => s.label !== "GitHub").every((s) => s.href === "#social")).toBe(true);
  });
});
