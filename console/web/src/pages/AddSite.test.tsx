// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { api } from "@/api";
import { BrowserAuthPage } from "@/pages/BrowserAuth";
import { AuthReceivePage } from "@/pages/AuthReceive";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("Add a site", () => {
  it("adds leboncoin.* as waiting for his browser, with the Send to team bookmark and no terminal line", async () => {
    vi.spyOn(api, "listAuthSites").mockResolvedValue([]);
    vi.spyOn(api, "listSignedInCheck").mockResolvedValue([]);
    render(
      <MemoryRouter initialEntries={["/auth"]}>
        <BrowserAuthPage />
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByPlaceholderText(/leboncoin.fr/), { target: { value: "leboncoin.*" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    const row = await screen.findByTestId("pending-*.leboncoin.*");
    expect(row.textContent).toMatch(/waiting for your browser/);
    expect(screen.getByTestId("send-to-team").getAttribute("href")).toMatch(/^javascript:/);
    const text = document.body.textContent ?? "";
    for (const w of [/curl/, /Terminal/, /auth-sync/, /Re-sync/]) expect(text).not.toMatch(w);
  });

  it("refuses a pattern that would grab every site", async () => {
    vi.spyOn(api, "listAuthSites").mockResolvedValue([]);
    vi.spyOn(api, "listSignedInCheck").mockResolvedValue([]);
    render(
      <MemoryRouter initialEntries={["/auth"]}>
        <BrowserAuthPage />
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByPlaceholderText(/leboncoin.fr/), { target: { value: "*.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/too broad/);
  });
});

describe("receive page", () => {
  it("starts a fresh sync for the site, uploads the page's cookies and wipes them from the address bar", async () => {
    vi.spyOn(api, "listAuthSites").mockResolvedValue([]);
    const start = vi.spyOn(api, "startAuthSync").mockResolvedValue({ token: "as" + "1".repeat(32) } as never);
    const upload = vi
      .spyOn(api, "uploadAuthSync")
      .mockResolvedValue({ result: { browser: "Chrome", profile: "Send to team", sites: [{ id: "s1", pattern: "*.leboncoin.fr", cookieCount: 2, domains: ["leboncoin.fr"] }] } } as never);
    window.history.replaceState(null, "", "/auth/receive#h=www.leboncoin.fr&c=" + encodeURIComponent("datadome=abc; _pk=1"));
    render(
      <MemoryRouter>
        <AuthReceivePage />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByTestId("receive-punchline").textContent).toMatch(/www.leboncoin.fr is with the team: 2 cookies/));
    expect(window.location.hash).toBe("");
    expect(start).toHaveBeenCalledWith({ patterns: ["*.leboncoin.fr"], browser: "Chrome" });
    expect(upload.mock.calls[0][1].cookies.map((c) => c.name)).toEqual(["datadome", "_pk"]);
    expect(document.body.textContent).not.toMatch(/abc/);
  });
});
