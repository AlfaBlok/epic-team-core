// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { UrgentInWork } from "@/api/review-types";
import { stillInWork, UrgentInWorkLines } from "@/components/urgentInWork";

/** E948-S289 (the owner 7 Dec: "is the request I made lost again?"): an urgent request shows in Urgent at once. */
const ROW: UrgentInWork = {
  repo: "notes",
  code: "E907-S3",
  name: "Three light laptops he can buy in town today",
  stage: "in work",
  stageText: "A worker is on it",
  worker: "run_f1af4337-e3eb-4bd0-926e-3eb29b086456",
  filedAt: "2026-12-07T19:02Z",
  lastStep: { text: "prices read live", at: "2026-12-07T19:13:00Z" },
};

afterEach(cleanup);

describe("urgent requests in work are grey one-liners that open on tap (E948-S295)", () => {
  it("draws one closed line per request: its ask and stage, nothing else", () => {
    render(<UrgentInWorkLines rows={[ROW, { ...ROW, code: "E907-S4", name: "A phone list" }]} />);
    const lines = screen.getAllByTestId("urgent-in-work");
    expect(lines).toHaveLength(2);
    expect(lines[0].textContent).toContain("Three light laptops");
    expect(lines[0].textContent).toContain("In work");
    expect(lines[0].className).toContain("text-muted-foreground");
    expect(screen.queryByTestId("urgent-in-work-open")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
  it("opens on tap: stage, worker, last step and one comment to the worker", () => {
    render(<UrgentInWorkLines rows={[{ ...ROW, spine: "docs/spines/root.md" }]} />);
    fireEvent.click(screen.getByTestId("urgent-in-work-line"));
    const open = screen.getByTestId("urgent-in-work-open");
    expect(open.textContent).toContain("A worker is on it");
    expect(open.textContent).toContain("Worker f1af4337");
    expect(screen.getByTestId("urgent-in-work-step").textContent).toContain("prices read live");
    expect(screen.getByTestId("urgent-comment-send").textContent).toContain("Send to the worker");
    expect(open.querySelectorAll("button").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByTestId("urgent-in-work-line"));
    expect(screen.queryByTestId("urgent-in-work-open")).toBeNull();
  });
  it("goes the moment its result card is in the inbox", () => {
    expect(stillInWork([ROW], [])).toEqual([ROW]);
    expect(stillInWork([ROW], [{ repo: "notes", ref: "E907-S3" }])).toEqual([]);
    expect(stillInWork([ROW], undefined)).toEqual([ROW]);
  });
  it("stays while its card is only a quiet kept line back in work (E948-S306)", () => {
    const kept = { kind: "updating" as const, since: "2026-12-08T14:23Z", backBy: "2026-12-08T15:23Z", late: false, subject: "Phones", shown: false, urgent: true };
    expect(stillInWork([ROW], [{ repo: "notes", ref: "E907-S3", kept }])).toEqual([ROW]);
    expect(stillInWork([ROW], [{ repo: "notes", ref: "E907-S3", kept: { ...kept, kind: "checking" } }])).toEqual([ROW]);
    // a kept card he was shown, its face with live buttons, is his card: the grey line goes
    expect(stillInWork([ROW], [{ repo: "notes", ref: "E907-S3", kept: { ...kept, shown: true }, face: {} as never }])).toEqual([]);
  });
  it("asked counts from the request that started this round, not the ticket's first (E948-S148, E907-S27's shape)", () => {
    // the owner, 8 Dec 16:01Z: "this is saying that I asked for these 20 hours ago ... This is a request from not 20 hours ago"
    const now = Date.now();
    const row = { ...ROW, filedAt: new Date(now - 20 * 3_600_000).toISOString(), askedAt: new Date(now - 22 * 60_000).toISOString() };
    render(<UrgentInWorkLines rows={[row]} />);
    fireEvent.click(screen.getByTestId("urgent-in-work-line"));
    const stage = screen.getByTestId("urgent-in-work-stage").textContent ?? "";
    expect(stage).toMatch(/asked 22 min/);
    expect(stage).not.toMatch(/20 h/);
  });
  it("past 30 minutes the line says it may be delayed and, opened, why", () => {
    render(<UrgentInWorkLines rows={[{ ...ROW, late: { why: "The worker is still on it and needs more time." } }]} />);
    expect(screen.getByTestId("urgent-in-work-word").textContent).toBe("May be delayed");
    fireEvent.click(screen.getByTestId("urgent-in-work-line"));
    expect(screen.getByTestId("urgent-late-why").textContent).toContain("needs more time");
  });
});
