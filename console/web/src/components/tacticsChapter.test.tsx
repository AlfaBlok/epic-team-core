// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/api";
import { TacticsChapterTab } from "./TacticsChapter";

/** one product's Tactics chapter answers first, then each tactic with its needs and know-how. */
describe("TacticsChapterTab", () => {
  afterEach(() => vi.restoreAllMocks());
  it("asks for its product and shows the answer, a stop per tactic, needs and know-how", async () => {
    const get = vi.fn().mockResolvedValue({
      product: "Product B",
      readAt: "2026-12-03T21:00:00Z",
      reachable: true,
      tactics: [
        { id: "cold-email", name: "Cold email", behaviour: "Send one email", products: ["Product B"], acts: [], now: "partly", reason: "", needs: [{ kind: "yes", what: "His send yes", ok: null, why: "asked per list" }], knowHow: [{ line: "Short and plain", source: "recording 570" }] },
        { id: "ads-meta", name: "Ads on Meta", behaviour: "A small paid test", products: ["Product B"], acts: [], now: "no", reason: "", needs: [{ kind: "account", what: "Meta access", ok: false, why: "waits on your answer" }], knowHow: [] },
      ],
    });
    (api as { getTactics?: unknown }).getTactics = get;
    render(<TacticsChapterTab product="Product B" />);
    await waitFor(() => expect(screen.getByTestId("tactics-answer").textContent).toContain("0 of 2 tactics can run now"));
    expect(get).toHaveBeenCalledWith("Product B");
    expect(screen.getAllByTestId("tactics-stop").map((e) => e.getAttribute("data-now"))).toEqual(["partly", "no"]);
    const t = screen.getAllByTestId("tactic");
    expect(t[0].textContent).toContain("Short and plain");
    expect(t[1].textContent).toContain("✗Meta access");
    expect(t[1].textContent).toContain("waits on your answer");
  });
});
