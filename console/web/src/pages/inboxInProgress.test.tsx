// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
 * E948-S313 (the owner's voice note vn_9d46f507, 8 Dec 23:49Z: "if it's a ticket that is marked urgent, then those show in
 * the urgent section, but otherwise, they're in this in progress"). Built on E948-S295's fixture:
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
const COOKING: UrgentInWork = { repo: "notes", code: "E907-S9", name: "One charger for his laptop and phone", stage: "in work", stageText: "A worker is on it", worker: "run_b297c1be-3744-4e26-a570-1dbcaacf975a", askedAt: new Date(Date.now() - 40 * 60_000).toISOString(), spine: "docs/spines/root.md" };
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
  vi.spyOn(api, "listInProgress").mockResolvedValue({ rows: [COOKING, { ...COOKING, code: "E907-S10", name: "Folded into a sent back card" }] });
  vi.spyOn(api as Required<typeof api>, "listSentBackCards").mockResolvedValue([{ id: "sb_1", ref: "E907-S10", repo: "notes", path: "docs/spines/root.md", title: "x", state: "in_progress", iteration: 2 }] as never);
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

const top = (id: string) => document.querySelector(`[data-testid="${id}"]`)?.textContent ?? "0";

function page() {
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
}

describe("In progress: every ticket in work that is not urgent, a grey line each (E948-S313)", () => {
  it("urgent stays in Urgent; every other ticket in work is one folded line in In progress, counted in no pill", async () => {
    page();
    const section = await waitFor(() => {
      const s = document.querySelector('[data-testid="in-progress"]');
      expect(s).toBeTruthy();
      return s!;
    });
    // the urgent one is not here, the one Sent back, in progress shows is not here twice
    const t = document.querySelector('[data-testid="in-progress-toggle"]');
    if (t?.getAttribute("aria-expanded") === "false") fireEvent.click(t);
    const lines = await waitFor(() => {
      const l = section.querySelectorAll('[data-testid="in-progress"][data-row]');
      expect(l.length).toBe(1);
      return l;
    });
    expect(lines[0].getAttribute("data-row")).toBe("notes/E907-S9");
    expect(lines[0].textContent).toContain("One charger for his laptop and phone");
    expect(lines[0].textContent).toContain("Worker b297c1be");
    expect(lines[0].textContent).toMatch(/40 min/);
    expect(section.querySelector('[data-row="notes/E907-S3"]')).toBeNull();
    // Urgent keeps its own grey line
    const u = document.querySelector('[data-testid="inbox-urgent-toggle"]');
    if (u?.getAttribute("aria-expanded") === "false") fireEvent.click(u);
    await waitFor(() => expect(document.querySelector('[data-testid="inbox-urgent"] [data-testid="urgent-in-work"][data-row="notes/E907-S3"]')).toBeTruthy());
    expect(document.querySelector('[data-testid="inbox-urgent"] [data-row="notes/E907-S9"]')).toBeNull();
    // nothing there waits on him: the top bar counts only the urgent ready card
    await waitFor(() => expect(top("topbar-needs-you")).toBe("1"));
    await waitFor(() => expect(inboxCountCheck().mismatches).toEqual([]));
  });

  it("a tap opens it: stage, worker, and one comment that goes to the worker with stage in_progress", async () => {
    const sent = vi.spyOn(api, "commentClosedCard").mockResolvedValue({ steered: "run_b297c1be" });
    page();
    const t = await waitFor(() => {
      const x = document.querySelector('[data-testid="in-progress-toggle"]');
      expect(x).toBeTruthy();
      return x!;
    });
    if (t.getAttribute("aria-expanded") === "false") fireEvent.click(t);
    fireEvent.click(await screen.findByTestId("in-progress-line"));
    const open = screen.getByTestId("in-progress-open");
    expect(open.textContent).toContain("A worker is on it");
    fireEvent.change(screen.getByTestId("in-progress-comment-box").querySelector("textarea")!, { target: { value: "USB-C only please" } });
    fireEvent.click(screen.getByTestId("in-progress-comment-send"));
    await waitFor(() => expect(sent).toHaveBeenCalled());
    expect(sent.mock.calls[0][0]).toMatchObject({ repo: "notes", ref: "E907-S9", path: "docs/spines/root.md", text: "USB-C only please", stage: "in_progress" });
  });
  // his note on the row, 9 Dec: "what does it mean that it's being reworked? ... why does it happen?" A card he gave a note
  // on is back in work; its old card, a quiet kept line, waits on nobody: it leaves Done and every count while in work.
  it("a card back in work leaves Done: its quiet being reworked line is on no list and in no count", async () => {
    const quiet = sampleReview({
      id: "rv_quiet",
      repo: "notes",
      ref: "E907-S9",
      milestoneId: "ms_x",
      title: "One charger for his laptop and phone",
      face: null,
      kept: { kind: "updating", since: "2026-12-09T00:04:15Z", backBy: "2026-12-09T01:04:15Z", late: false, subject: "One charger for his laptop and phone", shown: false },
    } as unknown as Partial<ReviewItem>);
    vi.spyOn(api, "listReviewItems").mockImplementation(((q?: { state?: string }) => Promise.resolve(q?.state ? [] : [done(1), done(2), urgentDone, quiet])) as never);
    page();
    await waitFor(() => expect(document.querySelector('[data-testid="in-progress"] [data-row="notes/E907-S9"]') ?? document.querySelector('[data-testid="in-progress-toggle"]')).toBeTruthy());
    await waitFor(() => expect(top("topbar-review")).toBe("2"));
    expect(document.querySelector('[data-review-id="rv_quiet"]')).toBeNull();
    expect(document.body.textContent).not.toContain("being reworked");
    await waitFor(() => expect(inboxCountCheck().mismatches).toEqual([]));
  });
});
