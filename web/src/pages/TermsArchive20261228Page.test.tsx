import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubLegalFetch } from "../test/legalFetch";
import TermsArchivePage from "./TermsArchivePage";

describe("/terms/2026-12-28", () => {
  beforeEach(() => stubLegalFetch());
  afterEach(() => vi.unstubAllGlobals());

  it("shows the December 28 Terms with the archive note and a link to the current Terms", async () => {
    const { container } = render(
      <MemoryRouter initialEntries={["/terms/2026-12-28"]}>
        <TermsArchivePage version="2026-12-28" />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/Last updated: December 28, 2026/)).toBeInTheDocument();
    expect(container.querySelector("[data-terms-archive]")?.textContent).toMatch(/dated December 28, 2026 \(earlier version\), kept.*It does not change/);
    expect(screen.getByRole("link", { name: "Current Terms" })).toHaveAttribute("href", "/terms");
  });
});
