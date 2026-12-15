// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { api, type PendingItem, type ReviewItem, type StatusBatch, type WaitingItem } from "@/api";
import { WaitingOnYou } from "@/components/waiting";
import { WaitingForReview } from "@/components/review";
import { InboxSortControl, InboxSortScope } from "@/components/homeSection";
import { shownAgeAt } from "@/lib/cardSeen";

// (the owner 15 Dec, vn_6d4ca1f6): "Can the sorting apply to all sections? ... I put most recent, and I don't
// think it's actually sorting by most recent. I want the latest at the top ... We should never lose sight of the age."

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
beforeEach(() => localStorage.clear());

const ask = (id: string, code: string, since: string): WaitingItem =>
  ({
    id,
    source: "ask",
    state: "open",
    repo: "home_repo",
    code,
    milestoneId: "ms_x",
    milestoneTitle: "home_repo",
    path: "docs/spines/epic-9.md",
    line: 12,
    title: `row of ${code}`,
    ask: "decide",
    question: `Question ${code}?`,
    contextLinks: [],
    owner: { label: "Delivery Manager" },
    decidable: false,
    since,
  }) as unknown as WaitingItem;
const batch = (items: PendingItem[]): StatusBatch => ({ milestones: [], items, needsYou: items.length, at: "2026-11-01T16:00:00Z" });
const pending = (w: WaitingItem): PendingItem => ({ id: w.id, kind: "ask", state: "open", milestoneId: "ms_x", title: w.title, since: w.since });
const review = (id: string, at: string, extra: Partial<ReviewItem> = {}): ReviewItem =>
  ({ id, title: `Review ${id}`, liveUrl: "https://team.example.com/", state: "review", liveStatus: 200, checkedAt: at, createdAt: at.slice(0, 10), inboxAt: at, ...extra }) as ReviewItem;

// server (priority) order: middle, oldest, newest
const asks = [ask("wj_b", "E909-A2", "2026-10-20T00:00:00Z"), ask("wj_a", "E909-A1", "2026-10-01T00:00:00Z"), ask("wj_c", "E909-A3", "2026-10-30T00:00:00Z")];
// the same day (createdAt is a day only), different hours; rv_b and rv_d share a topic
const topic = { id: "g1", topic: "House", size: 2 };
const reviews = [
  review("rv_a", "2026-12-12T09:00:00Z"),
  review("rv_b", "2026-12-12T10:00:00Z", { compact: topic } as Partial<ReviewItem>),
  review("rv_c", "2026-12-12T18:00:00Z"),
  review("rv_d", "2026-12-12T08:00:00Z", { compact: topic } as Partial<ReviewItem>),
];
const questions = () => screen.getAllByTestId("waiting-card").map((c) => c.textContent!.match(/Question (E909-A\d)\?/)![1]);
const reviewTitles = () => screen.getAllByTestId("review-card").map((c) => c.textContent!.match(/Review (rv_\w)/)![1]);

function inbox() {
  return render(
    <MemoryRouter>
      <InboxSortScope>
        <InboxSortControl />
        <WaitingOnYou title="Blocked on you" fold="blocked" />
        <WaitingForReview fold="review" />
      </InboxSortScope>
    </MemoryRouter>,
  );
}

describe("one sort for every inbox section", () => {
  beforeEach(() => {
    vi.spyOn(api, "listWaitingOnOwner").mockResolvedValue(asks);
    vi.spyOn(api, "listStatus").mockResolvedValue(batch(asks.map(pending)));
    vi.spyOn(api, "listReviewItems").mockResolvedValue(reviews);
  });

  it("draws one picker, none per section", async () => {
    inbox();
    await waitFor(() => expect(reviewTitles()).toHaveLength(4));
    expect(screen.getAllByLabelText("Sort")).toHaveLength(1);
    expect(screen.getByTestId("inbox-sort")).toBeTruthy();
    expect(screen.queryByTestId("waiting-on-you-sort")).toBeNull();
    expect(screen.queryByTestId("waiting-for-review-sort")).toBeNull();
  });

  it("Most recent puts the latest on top in every section, nothing jumping ahead", async () => {
    inbox();
    await waitFor(() => expect(questions()).toHaveLength(3));
    await waitFor(() => expect(reviewTitles()).toHaveLength(4));
    fireEvent.change(screen.getByTestId("inbox-sort"), { target: { value: "recent" } });
    expect(questions()).toEqual(["E909-A3", "E909-A2", "E909-A1"]);
    // by the hour it reached the inbox (not the day), each card of the topic group in its own place by age
    expect(reviewTitles()).toEqual(["rv_c", "rv_b", "rv_a", "rv_d"]);
    expect(screen.queryByTestId("compact-topic")).toBeNull();
    fireEvent.change(screen.getByTestId("inbox-sort"), { target: { value: "oldest" } });
    expect(questions()).toEqual(["E909-A1", "E909-A2", "E909-A3"]);
    expect(reviewTitles()).toEqual(["rv_d", "rv_a", "rv_b", "rv_c"]);
    expect(localStorage.getItem("teamHome.sort.inbox")).toBe("oldest");
  });

  it("Highest priority keeps the server order with a topic's cards together", async () => {
    inbox();
    await waitFor(() => expect(reviewTitles()).toHaveLength(4));
    expect(reviewTitles()).toEqual(["rv_a", "rv_b", "rv_d", "rv_c"]);
  });

  it("the choice is remembered for the whole inbox", async () => {
    localStorage.setItem("teamHome.sort.inbox", "recent");
    inbox();
    await waitFor(() => expect(questions()).toEqual(["E909-A3", "E909-A2", "E909-A1"]));
    await waitFor(() => expect(reviewTitles()).toEqual(["rv_c", "rv_b", "rv_a", "rv_d"]));
  });
});

describe("a card ranks by the age it shows", () => {
  it("a new (unseen) card is the newest; a seen one counts from when he first saw it", () => {
    const seen = shownAgeAt({ id: "a", inboxAt: "2026-12-01T00:00:00Z", seenAt: "2026-12-14T00:00:00Z" })!;
    const fresh = shownAgeAt({ id: "b", inboxAt: "2026-12-01T00:00:00Z", unseen: true })!;
    const older = shownAgeAt({ id: "c", inboxAt: "2026-12-10T00:00:00Z" })!;
    expect(seen).toBe(Date.parse("2026-12-14T00:00:00Z"));
    expect(fresh).toBeGreaterThan(seen);
    expect(older).toBeLessThan(seen);
    expect(shownAgeAt({ id: "d" })).toBeUndefined();
  });

  it("the age never gives way on a phone's one-row top line", () => {
    const css = readFileSync(join(__dirname, "../polish.css"), "utf8");
    expect(css).toContain("span:not([data-card-kind-word], [data-card-age]) { flex-shrink: 1;");
    expect(css).toMatch(/\[data-card-meta\] > \[data-card-age\] \{ flex-shrink: 0 !important; overflow: visible !important;/);
  });
});
