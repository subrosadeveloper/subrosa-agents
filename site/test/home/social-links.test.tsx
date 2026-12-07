// The footer's social icons: GitHub links to the live public repo (a real href, so outsiders and the launch-visible
// check can follow it); Telegram links to the team's public channel; X links to the project account.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { footer } from "../../src/data/mocks/home";
import { SocialLinks } from "../../src/views/home/social-links";

const REPO = "https://github.com/subrosadeveloper/subrosa-agents";
const TG = "https://t.me/subrosaelysium";
const X = "https://x.com/Subrosaprotocol";

afterEach(() => cleanup());

describe("footer social links", () => {
  it("GitHub is a link to the public repo", () => {
    render(<SocialLinks />);
    const gh = screen.getByRole("link", { name: "GitHub" });
    expect(gh.getAttribute("href")).toBe(REPO);
    expect(gh.closest(".social-links")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "GitHub" })).toBeNull();
  });

  it("Telegram is a link to the public channel", () => {
    render(<SocialLinks />);
    expect(screen.getByRole("link", { name: "Telegram" }).getAttribute("href")).toBe(TG);
    expect(screen.queryByRole("button", { name: "Telegram" })).toBeNull();
  });

  it("X is a link to the project account", () => {
    render(<SocialLinks />);
    expect(screen.getByRole("link", { name: "X" }).getAttribute("href")).toBe(X);
    expect(screen.queryByRole("button", { name: "X" })).toBeNull();
  });

  it("the footer data names the same repo", () => {
    expect(footer.social.find((s) => s.label === "GitHub")?.href).toBe(REPO);
    expect(footer.social.find((s) => s.label === "Telegram")?.href).toBe(TG);
    expect(footer.social.find((s) => s.label === "X")?.href).toBe(X);
  });
});
