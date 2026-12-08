// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { UrgentInWork } from "@/api/review-types";
import { api, type PendingItem, type ReviewItem, type StatusBatch } from "@/api";
import { TeamPage } from "@/pages/Team";
import { TopBarPills } from "@/components/Layout";
import { forgetOtherWorlds } from "@/components/otherWorlds";
import { sampleReview } from "@/components/cardInventory";
import { forgetWorld } from "@/lib/useSocial";
import { ProjectProvider } from "@/lib/project";
import { SKINS, SkinProvider } from "@/lib/skin";
import { inboxCountCheck } from "@/lib/countCheck";
import { resetSent } from "@/lib/sentRows";
import { resetReviewGone } from "@/lib/inbox";
import { resetSnoozes } from "@/lib/snooze";

/**
 * E948-S295 (the owner's chat 7 Dec ~20:30Z): in Urgent his ready cards come first, the requests still in work below them
 * as grey one-liners, counted in no pill. Built on the E948-S178 fixture:
 * E948-S178, a regression of E948-S141 (the owner 22 Nov 20:57Z, vn_facd277a: "The inbox count is wrong again. It's
 * showing three, but there is only two waiting for review and one in Urgent. The one in Urgent is a red one ... it's being
 * counted as one of the green ones."). Urgent is a red section: every card in it counts red, once, never green.
 */
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const base = sampleReview().face!;
const done = (n: number) => sampleReview({ id: `rv_done_${n}`, ref: `E900-S${n}`, milestoneId: "ms_x", face: { ...base, title: `Finished work number ${n}.` } } as Partial<ReviewItem>);
// finished work he called urgent: not a decision, so before the fix it counted green while drawn in the red Urgent section
const urgentDone = sampleReview({
  id: "rv_urgent",
  ref: "E900-S7",
  milestoneId: "ms_x",
  ownerPriority: { level: "high", ref: "E900-S7", why: "he asked for it today" },
  face: { ...base, title: "The urgent thing was made.", ready: { why: "urgent", whyText: "You marked it urgent", where: "The page", url: "http://example.com/u" } },
} as Partial<ReviewItem>);
const IN_WORK: UrgentInWork = { repo: "notes", code: "E907-S3", name: "A phone list he can buy today", stage: "in work", stageText: "A worker is on it", filedAt: "2026-12-07T20:20Z", spine: "docs/spines/root.md" };
const batch = (items: PendingItem[]): StatusBatch => ({ milestones: [], items, needsYou: items.length, at: new Date().toISOString() });

beforeEach(() => {
  localStorage.clear();
  forgetWorld();
  forgetOtherWorlds();
  vi.spyOn(api, "listReviewItems").mockImplementation(((q?: { state?: string }) => Promise.resolve(q?.state ? [] : [done(1), done(2), urgentDone])) as never);
  vi.spyOn(api, "listStatus").mockResolvedValue(batch([]));
  vi.spyOn(api, "listWaitingOnOwner").mockResolvedValue([]);
  vi.spyOn(api, "listCompanyWorlds").mockResolvedValue({ worlds: [] });
  vi.spyOn(api, "listUrgentInWork").mockResolvedValue({ rows: [IN_WORK] });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  forgetOtherWorlds();
  resetSent();
  resetReviewGone();
  resetSnoozes();
});

const pill = (id: string) => document.querySelector(`[data-testid="${id}-count"]`)?.textContent;
const top = (id: string) => document.querySelector(`[data-testid="${id}"]`)?.textContent ?? "0";

describe("Urgent: ready cards first, requests in work below as grey lines (E948-S295)", () => {
  it("draws the ready card above the grey line, and counts only the card", async () => {
    render(
      <SkinProvider skin={SKINS.console}>
        <MemoryRouter initialEntries={["/inbox"]}>
          <ProjectProvider>
            <TopBarPills counts={undefined} />
            <TeamPage />
          </ProjectProvider>
        </MemoryRouter>
      </SkinProvider>,
    );
    await waitFor(() => expect(pill("inbox-urgent")).toBe("1"));
    const t = document.querySelector('[data-testid="inbox-urgent-toggle"]');
    if (t?.getAttribute("aria-expanded") === "false") fireEvent.click(t);
    const line = await waitFor(() => {
      const l = document.querySelector('[data-testid="inbox-urgent"] [data-testid="urgent-in-work"]');
      expect(l).toBeTruthy();
      return l!;
    });
    const card = document.querySelector('[data-testid="inbox-urgent"] [data-inbox-card="review:rv_urgent"]')!;
    expect(card).toBeTruthy();
    expect(card.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line.textContent).toContain("A phone list he can buy today");
    expect(line.hasAttribute("data-inbox-open")).toBe(false);
    expect(top("topbar-needs-you")).toBe("1");
    await waitFor(() => expect(inboxCountCheck().mismatches).toEqual([]));
  });

  // E948-S306 (the owner's voice note 8 Dec 14:53Z): his urgent phone request was back in work (a new round on his note), its
  // last card kept as one quiet line with no face, and no grey line showed: the quiet line hid it. The shape of that row.
  it("a request back in work whose card is only a quiet kept line shows as its grey line, not a card", async () => {
    const quiet = sampleReview({
      id: "rv_quiet",
      repo: "errands",
      ref: "E907-S27",
      title: "Phones like the two he wanted",
      status: "in progress (scatter plots: price vs battery)",
      face: null,
      kept: { kind: "updating", since: "2026-12-08T14:23:26Z", backBy: "2026-12-08T15:23:26Z", late: false, subject: "Phones like the two he wanted", shown: false, urgent: true },
      ticket: { urgency: "urgent", state: "working", attempts: 1 },
    } as unknown as Partial<ReviewItem>);
    vi.spyOn(api, "listReviewItems").mockImplementation(((q?: { state?: string }) => Promise.resolve(q?.state ? [] : [done(1), urgentDone, quiet])) as never);
    vi.spyOn(api, "listUrgentInWork").mockResolvedValue({
      rows: [{ repo: "errands", code: "E907-S27", name: "Phones he can get in town now", stage: "in work", stageText: "A worker is on it", worker: "run_91e3f371-b5fe-4347-a74d-d82811c2820b", filedAt: "2026-12-07T19:02Z", spine: "docs/spines/root.md" }],
    });
    render(
      <SkinProvider skin={SKINS.console}>
        <MemoryRouter initialEntries={["/inbox"]}>
          <ProjectProvider>
            <TopBarPills counts={undefined} />
            <TeamPage />
          </ProjectProvider>
        </MemoryRouter>
      </SkinProvider>,
    );
    await waitFor(() => expect(pill("inbox-urgent")).toBe("1"));
    const t = document.querySelector('[data-testid="inbox-urgent-toggle"]');
    if (t?.getAttribute("aria-expanded") === "false") fireEvent.click(t);
    const line = await waitFor(() => {
      const l = document.querySelector('[data-testid="inbox-urgent"] [data-testid="urgent-in-work"][data-row="errands/E907-S27"]');
      expect(l).toBeTruthy();
      return l!;
    });
    expect(line.textContent).toContain("Phones he can get in town now");
    expect(line.textContent).toContain("In work");
    expect(document.querySelector('[data-testid="inbox-urgent"] [data-review-id="rv_quiet"]')).toBeNull();
    expect(document.querySelectorAll('[data-testid="urgent-in-work"][data-row="errands/E907-S27"]')).toHaveLength(1);
    // the top bar's red number counts the one ready card, never the request in work (its grey line or its quiet card)
    await waitFor(() => expect(top("topbar-needs-you")).toBe("1"));
    await waitFor(() => expect(inboxCountCheck().mismatches).toEqual([]));
  });
});
