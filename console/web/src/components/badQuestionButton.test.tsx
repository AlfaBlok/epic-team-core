// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { api, type PendingItem, type ReviewItem } from "@/api";
import type { CardFace } from "@/api/review-types";
import { ACTION, badQuestionWords } from "@/components/cardActions";
import { sampleAsk } from "@/components/cardInventory";
import { WaitingForReview } from "@/components/review";
import { StatusItemRow, WaitingCard } from "@/components/waiting";
import { resetReviewGone } from "@/lib/inbox";

/**
 * The owner's note on a card, 6 Dec 01:55Z: "I want a button to signal bad question. I don't get this card". Every
 * card in his inbox (an ask, a status card of an ask, a review card) has it beside its own buttons; one press sends it back to
 * its owner as feedback (never an answer), with his words from the note box.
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

describe("Bad question on every inbox card", () => {
  it("the label is his words", () => {
    expect(ACTION.bad.label).toBe("Bad question");
    expect(badQuestionWords()).toBe("bad question: rewrite this card or drop it");
    expect(badQuestionWords("I don't get this card")).toBe("bad question: rewrite this card or drop it. His words: I don't get this card");
  });

  it("an ask card sends it as feedback, never an answer, and keeps its other buttons", async () => {
    render(
      <MemoryRouter>
        <WaitingCard item={sampleAsk({ id: "w_bad", ask: "decide", options: ["Train", "Bus"], question: "Which way to Mestre tonight?" })} />
      </MemoryRouter>,
    );
    const spy = vi.spyOn(api, "respondToWaiting").mockResolvedValue(answered);
    expect(screen.getByTestId("card-duplicate")).toBeTruthy();
    const b = screen.getByTestId("card-bad-question");
    expect(b.textContent).toContain("Bad question");
    fireEvent.click(b);
    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(spy.mock.calls[0]![0]).toBe("w_bad");
    expect(spy.mock.calls[0]![1]).toMatchObject({ kind: "feedback", text: "bad question: rewrite this card or drop it" });
  });

  it("a status card of an ask has it too", async () => {
    const held: PendingItem = { id: "ask:acme:E907-A3", kind: "ask", state: "open", milestoneId: "ms_1", ask: "decide", code: "E907-A3", repo: "acme", title: "E907-S2 numbers", question: "You decide: how do the two desks get their own WhatsApp numbers? Why: one each." };
    render(
      <MemoryRouter>
        <StatusItemRow item={held} />
      </MemoryRouter>,
    );
    const spy = vi.spyOn(api, "respondToWaiting").mockResolvedValue(answered);
    fireEvent.click(screen.getByTestId("card-bad-question"));
    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(spy.mock.calls[0]![1]).toMatchObject({ kind: "feedback", text: "bad question: rewrite this card or drop it", milestoneId: "ms_1" });
  });

  it("a review card sends it back through the bad question route, beside its other buttons", async () => {
    const face: CardFace = {
      project: { name: "TEST Epic Team", url: "https://team.example.com/" },
      goal: { text: "We want cards he understands.", code: "PLAN-990" },
      tasks: { done: 0, total: 1 },
      title: "Last night's Mestre route was answered.",
      taskGoal: "We want cards he understands.",
      delivered: [{ ok: true, text: "The route is on the page." }],
      evidence: { url: "https://team.example.com/", label: "Open the route" },
      screenshot: "docs/status/test.png",
      tree: [],
      after: "",
      next: [],
      closesGoal: false,
      openInGoal: [],
    };
    const item: ReviewItem = { id: "rv_bad", title: "TEST card", liveUrl: "https://team.example.com/", ref: "T990-B4", repo: "e67-feedback-test", path: "docs/spines/bad.md", milestoneId: "ms_t", state: "review", status: "review", liveStatus: 200, checkedAt: "2026-12-06T01:00:00Z", createdAt: "2026-12-06", verdict: { kind: "card" }, face };
    vi.spyOn(api, "listReviewItems").mockImplementation(async (q?: { state?: string }) => (q?.state ? [] : [item]));
    const spy = vi.spyOn(api, "badQuestionReviewItem").mockResolvedValue({ ...item, state: "relaunched" });
    render(
      <MemoryRouter>
        <WaitingForReview fold="review" />
      </MemoryRouter>,
    );
    const card = await screen.findByTestId("review-card");
    expect(within(card).getByTestId("review-complete")).toBeTruthy();
    expect(within(card).getByTestId("card-duplicate")).toBeTruthy();
    fireEvent.click(within(card).getByTestId("card-bad-question"));
    await waitFor(() => expect(spy).toHaveBeenCalledWith("rv_bad", ""));
  });

  it("a held post has it too, beside Schedule and Decline: one press, back to its writer, never sent", async () => {
    const item: ReviewItem = {
      id: "post~social~P-0063", kind: "post", title: "TEST post", liveUrl: "/posts/social/P-0063", ref: "P-0063", repo: "social", path: "data/posts.md", state: "review", status: "held", createdAt: "2026-12-07", milestoneId: "ms_c", verdict: { kind: "card" },
      post: { tenantId: "social", repo: "social", id: "P-0063", kind: "post", platform: "Reddit", community: "r/test", slot: "2099-11-04 09:00", title: "TEST post", text: "Words.", images: [], project: { name: "TEST social", url: "https://social.example.com/" }, campaign: "Week 1", pageUrl: "/posts/social/P-0063" },
    } as ReviewItem;
    vi.spyOn(api, "listReviewItems").mockImplementation(async (q?: { state?: string }) => (q?.state ? [] : [item]));
    const spy = vi.spyOn(api, "badQuestionReviewItem").mockResolvedValue({ ...item, state: "relaunched" });
    const schedule = vi.spyOn(api, "completeReviewItem");
    const deny = vi.spyOn(api, "denyReviewItem");
    render(
      <MemoryRouter>
        <WaitingForReview fold="review" />
      </MemoryRouter>,
    );
    const card = await screen.findByTestId("review-card");
    expect(card.getAttribute("data-kind")).toBe("post");
    expect(within(card).getByTestId("review-schedule")).toBeTruthy();
    expect(within(card).getByTestId("review-deny")).toBeTruthy();
    const b = within(card).getByTestId("card-bad-question");
    expect(b.textContent).toBe(ACTION.bad.label);
    expect(b.getAttribute("title")).toBe(ACTION.bad.postHint);
    fireEvent.click(b);
    await waitFor(() => expect(spy).toHaveBeenCalledWith("post~social~P-0063", ""));
    expect(schedule).not.toHaveBeenCalled();
    expect(deny).not.toHaveBeenCalled();
  });
});
