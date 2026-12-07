// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { UrgentInWork } from "@/api/review-types";
import { stillInWork, UrgentInWorkCards } from "@/components/urgentInWork";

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

describe("urgent requests on their way (E948-S289)", () => {
  it("draws the ask, its stage, worker and last step", () => {
    render(<UrgentInWorkCards rows={[ROW]} />);
    const card = screen.getByTestId("urgent-in-work");
    expect(card.textContent).toContain("Three light laptops");
    expect(card.textContent).toContain("A worker is on it");
    expect(card.textContent).toContain("Worker f1af4337");
    expect(screen.getByTestId("urgent-in-work-step").textContent).toContain("prices read live");
    expect(card.querySelector("[data-now]")?.textContent).toBe("In work");
  });
  it("goes the moment its result card is in the inbox", () => {
    expect(stillInWork([ROW], [])).toEqual([ROW]);
    expect(stillInWork([ROW], [{ repo: "notes", ref: "E907-S3" }])).toEqual([]);
    expect(stillInWork([ROW], undefined)).toEqual([ROW]);
  });
});

describe("past 30 minutes the card says it may be delayed, why, and takes his reply (E948-S289)", () => {
  it("draws the delay, the reason and a reply box to the ticket's owner", () => {
    render(<UrgentInWorkCards rows={[{ ...ROW, spine: "docs/spines/root.md", late: { why: "The worker is still on it and needs more time." } }]} />);
    const card = screen.getByTestId("urgent-in-work");
    expect(card.textContent).toContain("Urgent · may be delayed");
    expect(screen.getByTestId("urgent-late").textContent).toContain("We are working on it. It is past the 30 minutes and may be delayed.");
    expect(screen.getByTestId("urgent-late-why").textContent).toContain("needs more time");
    expect(screen.getByTestId("urgent-late-reply-send").textContent).toContain("Send to the owner");
  });
  it("shows no delay before its 30 minutes", () => {
    render(<UrgentInWorkCards rows={[ROW]} />);
    expect(screen.queryByTestId("urgent-late")).toBeNull();
  });
});
