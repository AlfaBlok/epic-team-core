// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { api, type AuthSync } from "@/api";
import { BrowserAuthPage } from "@/pages/BrowserAuth";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

const TOKEN = "as" + "1".repeat(32);
const COMMAND = `curl -sSL https://team.example/auth-sync/${TOKEN}.sh | sh`;
const pending = (over: Partial<AuthSync> = {}): AuthSync => ({
  token: TOKEN,
  status: "pending",
  patterns: ["*.leboncoin.*"],
  browserHint: "chrome",
  createdAt: "2026-12-07T13:00:00Z",
  expiresAt: "2099-12-07T13:10:00Z",
  command: COMMAND,
  scriptUrl: `https://team.example/auth-sync/${TOKEN}.sh`,
  ...over,
});

function renderPage() {
  vi.spyOn(api, "listAuthSites").mockResolvedValue([]);
  vi.spyOn(api, "listSignedInCheck").mockResolvedValue([]);
  render(
    <MemoryRouter initialEntries={["/auth?focus=add-site"]}>
      <BrowserAuthPage />
    </MemoryRouter>,
  );
}

describe("Add a site", () => {
  it("gives leboncoin.* its one-line Mac command, with no bookmark link to drag", async () => {
    const start = vi.spyOn(api, "startAuthSync").mockResolvedValue(pending());
    vi.spyOn(api, "getAuthSync").mockResolvedValue(pending());
    renderPage();
    fireEvent.change(screen.getByPlaceholderText(/leboncoin.fr/), { target: { value: "leboncoin.*" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    const command = await screen.findByTestId("sync-command");
    expect(command.textContent).toBe(COMMAND);
    expect(command.getAttribute("data-runs-on")).toBe("On your Mac, in the Terminal app");
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ patterns: ["*.leboncoin.*"] }));
    expect(screen.getByTestId("pending-*.leboncoin.*").textContent).toMatch(/waiting for your Mac/);
    expect(document.body.textContent).toMatch(/On your Mac, in the Terminal app/);
    expect(document.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(screen.queryByText(/Send to team/)).toBeNull();
  });

  it("says synced with the cookie count once his Mac has run it", async () => {
    vi.spyOn(api, "startAuthSync").mockResolvedValue(pending());
    vi.spyOn(api, "getAuthSync").mockResolvedValue(
      pending({ status: "synced", result: { browser: "Chrome", profile: "Default", sites: [{ pattern: "*.leboncoin.*", cookieCount: 0, domains: [] }] } }),
    );
    renderPage();
    fireEvent.change(screen.getByPlaceholderText(/leboncoin.fr/), { target: { value: "leboncoin.*" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(screen.getByTestId("pending-*.leboncoin.*").textContent).toMatch(/no cookies found/));
    expect(screen.queryByTestId("sync-command")).toBeNull();
  });

  it("offers a new command when the old one expired", async () => {
    const start = vi.spyOn(api, "startAuthSync").mockResolvedValue(pending());
    vi.spyOn(api, "getAuthSync").mockResolvedValue(pending({ status: "expired" }));
    renderPage();
    fireEvent.change(screen.getByPlaceholderText(/leboncoin.fr/), { target: { value: "leboncoin.fr" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    fireEvent.click(await screen.findByRole("button", { name: /New command/ }));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
  });

  it("refuses a pattern that would grab every site", async () => {
    renderPage();
    fireEvent.change(screen.getByPlaceholderText(/leboncoin.fr/), { target: { value: "*.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/too broad/);
  });
});
