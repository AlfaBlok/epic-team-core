// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ReviewCard, keptWords } from "@/components/review";
import { sampleReview } from "@/components/cardInventory";

// E948-S253 (the owner, chat 5 Dec ~17:10Z: "I asked for itinerary ideas, can't see anything ... Did we lose?"): a card he
// was shown stays while reworked or held, its buttons off and one line on top; a held row he never saw is one quiet line.

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

afterEach(cleanup);

const since = "2026-12-05T16:40:00Z";
const backBy = "2099-12-05T17:40:00Z"; // never late on the day the test runs

describe("E948-S253 kept cards", () => {
  it("a card being updated keeps its last version, every button live, with its new-version line", () => {
    const item = { ...sampleReview(), kept: { kind: "updating" as const, since, backBy, late: false, subject: "Trip options", shown: true } };
    const { container, getByTestId } = render(<MemoryRouter><ReviewCard item={item} /></MemoryRouter>);
    expect(getByTestId("kept-line").textContent).toMatch(/^Being updated, new version at ~/);
    expect(container.querySelector("[data-testid=review-title]")).toBeTruthy();
    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.length).toBeGreaterThan(0);
    // (the owner, 7 Dec: "Why are the buttons disabled here?"): he answers what he sees
    expect(container.querySelector("fieldset[disabled]")).toBeNull();
    // (Voice is off only where the test browser has no microphone)
    expect(buttons.filter((b) => !/Voice/.test(b.textContent ?? "")).every((b) => !b.disabled)).toBe(true);
  });

  it("a held row he never saw is one quiet line, no card face", () => {
    const item = { ...sampleReview(), face: undefined, kept: { kind: "checking" as const, since, backBy, late: false, subject: "Sunday trip options", shown: false } };
    const { container, getByTestId } = render(<MemoryRouter><ReviewCard item={item} /></MemoryRouter>);
    expect(getByTestId("kept-line").textContent).toMatch(/^Sunday trip options: ready, being checked, back in minutes\. Held /);
    expect(container.querySelectorAll("button")).toHaveLength(0);
    expect(container.querySelector("[data-testid=review-title]")).toBeNull();
  });

  it("a quiet line still opens its one page; with none it shows no link", () => {
    const k = { kind: "updating" as const, since, backBy, late: true, subject: "Phones", shown: false };
    const item = { ...sampleReview(), face: undefined, links: [{ url: "https://pages.example/phones/?focus=best#best", title: "Open the page" }], liveUrl: "https://pages.example/phones/?focus=best#best", kept: k };
    const { getByTestId, unmount } = render(<MemoryRouter><ReviewCard item={item} /></MemoryRouter>);
    expect(getByTestId("kept-link").getAttribute("href")).toBe("https://pages.example/phones/?focus=best#best");
    unmount();
    const bare = { ...sampleReview(), face: undefined, links: [], liveUrl: "", kept: k };
    const { container } = render(<MemoryRouter><ReviewCard item={bare} /></MemoryRouter>);
    expect(container.querySelector("[data-testid=kept-link]")).toBeNull();
  });

  it("turns red past its limit", () => {
    const k = { kind: "checking" as const, since, backBy: "2026-12-05T17:10:00Z", late: false, subject: "Trip", shown: false };
    expect(keptWords(k, new Date("2026-12-05T17:00:00Z").getTime()).late).toBe(false);
    const w = keptWords(k, new Date("2026-12-05T17:11:00Z").getTime());
    expect(w.late).toBe(true);
    expect(w.text).toMatch(/still being checked since .*The team was told\./);
    expect(keptWords({ ...k, kind: "updating", shown: true }, new Date("2026-12-05T17:11:00Z").getTime()).text).toMatch(/new version is late/);
  });
});
