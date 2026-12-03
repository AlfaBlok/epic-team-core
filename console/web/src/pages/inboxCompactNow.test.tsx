// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { api } from "@/api";
import { TeamPage } from "@/pages/Team";
import { forgetOtherWorlds } from "@/components/otherWorlds";
import { sampleReview } from "@/components/cardInventory";
import { forgetWorld } from "@/lib/useSocial";
import { ProjectProvider } from "@/lib/project";
import { SKINS, SkinProvider } from "@/lib/skin";
import { inboxExtras } from "@/lib/inboxOnly";
import { CompactNowButton, COMPACT_POLL_MS } from "@/components/compactNowButton";
import { invalidate } from "@/lib/data";

vi.mock("@/lib/data", async (orig) => ({ ...(await orig<typeof import("@/lib/data")>()), invalidate: vi.fn() }));

/**
 * E948-S248, the owner's note e-d1637e (3 Dec): "I should also get a, a, a button to compact inbox. ... when I'm online,
 * if I'm on my phone, I want to be able to press that button, and then that is, is triggered. ... It may take a few
 * minutes, but it's like an off-sync compaction, UX triggered." The button sits on the Inbox's header in both skins,
 * starts the pass in the background, and the inbox reads its cards again when the pass ends.
 */
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  forgetOtherWorlds();
});
beforeEach(() => {
  localStorage.clear();
  forgetWorld();
  forgetOtherWorlds();
  vi.spyOn(api, "listReviewItems").mockResolvedValue([sampleReview({ id: "rv_done", ref: "E900-S4" })] as never);
});
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

describe("Compact now on the Inbox (E948-S248)", () => {
  for (const skin of ["console", "social"] as const) {
    it(`${skin} skin: the Inbox header carries the button, and the inbox rule (L-87) knows it`, async () => {
      vi.spyOn(api, "compactNowStatus").mockResolvedValue({ state: "idle" });
      render(
        <SkinProvider skin={SKINS[skin]}>
          <MemoryRouter initialEntries={["/inbox"]}>
            <ProjectProvider>
              <main>
                <TeamPage only={skin === "social" ? "inbox" : undefined} />
              </main>
            </ProjectProvider>
          </MemoryRouter>
        </SkinProvider>,
      );
      const b = await screen.findByTestId("compact-now-button");
      expect(b.textContent).toContain("Compact now");
      expect(b.className).toContain("max-sm:min-h-11"); // a full thumb's tap on the phone
      expect(inboxExtras(document.querySelector("main"), () => true).filter((x) => /compact/i.test(x))).toEqual([]);
    });
  }

  it("a press starts the pass, says Compacting while it runs, and reads the inbox again when it is done", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const status = vi.spyOn(api, "compactNowStatus").mockResolvedValue({ state: "idle" });
    const start = vi.spyOn(api, "compactNow").mockResolvedValue({ state: "running", startedAt: "2026-12-03T15:00:00Z" });
    render(<CompactNowButton />);
    fireEvent.click(screen.getByTestId("compact-now-button"));
    await waitFor(() => expect(screen.getByTestId("compact-now-button").textContent).toContain("Compacting"));
    expect(start).toHaveBeenCalledTimes(1);
    expect((screen.getByTestId("compact-now-button") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("compact-now-line").textContent).toContain("a few minutes");
    status.mockResolvedValue({ state: "done", startedAt: "2026-12-03T15:00:00Z", finishedAt: "2026-12-03T15:02:00Z", result: "71 cards are now 64" });
    vi.mocked(invalidate).mockClear();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COMPACT_POLL_MS + 10);
    });
    await waitFor(() => expect(screen.getByTestId("compact-now-line").textContent).toBe("Inbox compacted: 71 cards are now 64."));
    expect(screen.getByTestId("compact-now-button").textContent).toContain("Compact now");
    expect(invalidate).toHaveBeenCalledWith("inbox", "own"); // the cards are read again and show at once
  });

  it("a run already going (pressed on another screen) shows as running on open", async () => {
    vi.spyOn(api, "compactNowStatus").mockResolvedValue({ state: "running", startedAt: "2026-12-03T15:00:00Z" });
    render(<CompactNowButton />);
    await waitFor(() => expect(screen.getByTestId("compact-now-button").textContent).toContain("Compacting"));
  });

  it("a failed run says so and the button can be pressed again", async () => {
    vi.spyOn(api, "compactNowStatus").mockResolvedValue({ state: "idle" });
    vi.spyOn(api, "compactNow").mockRejectedValue(new Error("only the workspace's owner compacts its inbox"));
    render(<CompactNowButton />);
    fireEvent.click(screen.getByTestId("compact-now-button"));
    await waitFor(() => expect(screen.getByTestId("compact-now-line").textContent).toContain("did not finish"));
    expect((screen.getByTestId("compact-now-button") as HTMLButtonElement).disabled).toBe(false);
  });
});
