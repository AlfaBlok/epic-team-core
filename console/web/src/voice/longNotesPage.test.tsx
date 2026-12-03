// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { AppRoutes } from "@/App";
import { SKINS, SkinProvider } from "@/lib/skin";
import { MemoryRouter } from "react-router-dom";
import { NoteProvider } from "./NoteProvider";
import { clearNoteState } from "./useNote";
import { LongNoteRecorder, OnDevicePage } from "./OnDevice";

// (the owner, 3 Dec: "Yes: long notes go through the app"): the long notes page opens with one big record
// button to the Team desk, and every note says whether it landed.

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  clearNoteState();
});

function console200(enabled = true) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (u: string) => {
      if (String(u).endsWith("/state")) return new Response(JSON.stringify({ enabled, monthUsd: 0, limits: { monthCapUsd: 50 } }), { status: 200 });
      return new Response(JSON.stringify({}), { status: 200 });
    }),
  );
}

describe("long notes page", () => {
  it("opens with a big record button and says every note landed when none waits", async () => {
    console200();
    render(
      <MemoryRouter initialEntries={["/long-notes"]}>
        <NoteProvider>
          <OnDevicePage />
        </NoteProvider>
      </MemoryRouter>,
    );
    expect(screen.getByText("Long voice notes")).toBeTruthy();
    const b = await screen.findByTestId("long-note-button");
    await waitFor(() => expect(b.textContent).toContain("Start recording"));
    expect(screen.getByText(/saved on this phone first/)).toBeTruthy();
    await waitFor(() => expect(screen.getByText("Every note has landed")).toBeTruthy());
    expect(screen.getByText(/Landed, kept here/)).toBeTruthy();
  });

  it("says plainly when voice notes are off, never a dead button", async () => {
    console200(false);
    render(
      <MemoryRouter>
        <NoteProvider>
          <LongNoteRecorder base="/api/voice" />
        </NoteProvider>
      </MemoryRouter>,
    );
    const b = await screen.findByTestId("long-note-button");
    await waitFor(() => expect(b.textContent).toContain("Voice notes are off here"));
    expect((b as HTMLButtonElement).disabled).toBe(true);
  });
});

// (the owner, 3 Dec, on the long notes card: "Yes: I use this page"): one tap from the menu, beside Chat.
describe("the menu's Long notes item", () => {
  it("sits in the menu's top group right after Chat and opens the long notes page", async () => {
    console200();
    render(
      <SkinProvider skin={SKINS.console}>
        <MemoryRouter initialEntries={["/inbox"]}>
          <AppRoutes />
        </MemoryRouter>
      </SkinProvider>,
    );
    const nav = (await screen.findAllByTestId("nav-main"))[0];
    const link = within(nav).getByTestId("nav-long-notes");
    expect(link.getAttribute("href")).toBe("/long-notes");
    expect(link.textContent).toContain("Long notes");
    const hrefs = [...nav.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs.indexOf("/long-notes")).toBe(hrefs.indexOf("/chat") + 1);
  });
});
