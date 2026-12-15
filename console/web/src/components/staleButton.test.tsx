// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { api, type ReviewItem } from "@/api";
import type { CardFace } from "@/api/review-types";
import { ACTION } from "@/components/cardActions";
import { sampleAsk } from "@/components/cardInventory";
import { WaitingForReview } from "@/components/review";
import { WaitingCard } from "@/components/waiting";
import { resetReviewGone } from "@/lib/inbox";

/**
 * E948-S324 (his words on his other desk, 15 Dec): "it is like a park with a sign that says Stale so new
 * button stale". Every inbox card has Stale right beside Park; one tap closes it for good as no longer relevant.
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetReviewGone();
});

const answered = { id: "jr_1" } as Awaited<ReturnType<typeof api.respondToWaiting>>;
const nextTo = (b: HTMLElement) => {
  const park = b.parentElement?.querySelector('[data-testid="card-park"]') ?? b.nextElementSibling?.querySelector('[data-testid="card-park"]');
  return !!park;
};

describe("Stale beside Park on every inbox card (E948-S324)", () => {
  it("is called Stale", () => {
    expect(ACTION.stale.label).toBe("Stale");
    expect(ACTION.stale.words).toBe("stale: no longer relevant");
  });

  it("an ask card closes in one tap, as an answer with the stale words", async () => {
    render(
      <MemoryRouter>
        <WaitingCard item={sampleAsk({ id: "w_stale", ask: "approve", question: "Do you approve a launch banner for last week?" })} />
      </MemoryRouter>,
    );
    const spy = vi.spyOn(api, "respondToWaiting").mockResolvedValue(answered);
    const b = screen.getByTestId("card-stale");
    expect(b.textContent).toContain("Stale");
    expect(nextTo(b)).toBe(true);
    fireEvent.click(b);
    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(spy.mock.calls[0]![1]).toMatchObject({ kind: "answer", text: "stale: no longer relevant" });
  });

  it("a review card closes in one tap through the stale route", async () => {
    const face: CardFace = {
      project: { name: "TEST Epic Team", url: "https://team.example.com/" },
      goal: { text: "We want one card per question.", code: "PLAN-990" },
      tasks: { done: 0, total: 1 },
      title: "An old launch banner was added to the sidebar.",
      taskGoal: "We want one card per question.",
      delivered: [{ ok: true, text: "The banner is live." }],
      evidence: { url: "https://team.example.com/", label: "Open the sidebar" },
      screenshot: "docs/status/test.png",
      tree: [],
      after: "",
      next: [],
      closesGoal: false,
      openInGoal: [],
    };
    const item: ReviewItem = { id: "rv_stale", title: "TEST card", liveUrl: "https://team.example.com/", ref: "T990-B4", repo: "e67-feedback-test", path: "docs/spines/stale.md", milestoneId: "ms_t", state: "review", status: "review", liveStatus: 200, checkedAt: "2026-12-15T17:00:00Z", createdAt: "2026-12-15", verdict: { kind: "card" }, face };
    vi.spyOn(api, "listReviewItems").mockImplementation(async (q?: { state?: string }) => (q?.state ? [] : [item]));
    const spy = vi.spyOn(api, "staleReviewItem").mockResolvedValue({ ...item, state: "denied" });
    render(
      <MemoryRouter>
        <WaitingForReview fold="review" />
      </MemoryRouter>,
    );
    const card = await screen.findByTestId("review-card");
    const b = within(card).getByTestId("card-stale");
    expect(nextTo(b)).toBe(true);
    fireEvent.click(b);
    await waitFor(() => expect(spy).toHaveBeenCalledWith("rv_stale", ""));
  });
});
