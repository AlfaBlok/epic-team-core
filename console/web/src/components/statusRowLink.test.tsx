// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { PendingItem, WaitingItem } from "@/api";
import { goLink, StatusItemRow } from "@/components/waiting";

/**
 * E948-S269 (the owner, chat 6 Dec 21:32Z, his screenshot of the house card "What do you decide on Five quick questions so we
 * stop going in circles?" with nothing to open: "never i don't never want to see a card that that has no URL with it"): the
 * short status row his inbox draws when the full card is not in its list shows the card's one link on its face.
 */
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({}), { status: 404, headers: { "content-type": "application/json" } })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const row: PendingItem = {
  id: "wj_5534bff34e865568",
  kind: "ask",
  state: "open",
  milestoneId: "ms_house",
  ask: "decide",
  code: "HD-A124",
  repo: "house_decision",
  title: "HD-S205 Get unstuck: ask him the few questions that unlock a no-brainer",
  question: "You decide: five quick questions so we stop going in circles Why: one exciting path needs your answers",
  url: "http://pages.example.com:9204/unstuck/#questions",
};

describe("the short status row opens the card's page (E948-S269)", () => {
  it("his house card shows its questions page on its face", () => {
    render(
      <MemoryRouter>
        <StatusItemRow item={row} />
      </MemoryRouter>,
    );
    const a = screen.getByTestId("status-item-link");
    expect(a.getAttribute("href")).toBe("http://pages.example.com:9204/unstuck/#questions");
    expect(a.textContent).toMatch(/^Open the page/);
  });

  it("a spine on GitHub is never shown as the page", () => {
    render(
      <MemoryRouter>
        <StatusItemRow item={{ ...row, url: "https://github.com/Acme/house/blob/HEAD/EPIC.md?plain=1#L41" }} />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId("status-item-link")).toBeNull();
  });

  it("the full card falls back to the server's link when its words carry none", () => {
    const item = { id: "x", source: "ask", state: "open", milestoneId: "m", title: "t", ask: "decide", question: "Do we keep Valencia first?", contextLinks: [], owner: { kind: "none", label: "nobody" }, decidable: true, link: "https://cloud.example.app/houses/#valencia" } as unknown as WaitingItem;
    expect(goLink(item)?.href).toBe("https://cloud.example.app/houses/#valencia");
  });
});
