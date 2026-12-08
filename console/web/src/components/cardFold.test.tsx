// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import fs from "node:fs";
import path from "node:path";
import { api, type WaitingItem } from "@/api";
import { WaitingCard } from "@/components/waiting";
import { resetCardFolds } from "@/lib/cardFolds";
import { CardMeta, FoldScope } from "@/components/cardShell";

/**
 * E948-S307 (the owner, 8 Dec, vn_a7c107f0): when he is not ready for a card he collapses it instead of snoozing it; it
 * stays collapsed until he expands it, on his phone and his laptop; every card starts expanded.
 */
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetCardFolds();
});

const ask = (over: Partial<WaitingItem> = {}): WaitingItem => ({
  id: "wj_1",
  source: "ask",
  state: "open",
  who: "Sam",
  code: "T9-A1",
  milestoneId: "ms_1",
  milestoneTitle: "Inbox",
  nodeKey: "ms_1/T4",
  repo: "memo",
  path: "docs/spines/root.md",
  title: "Ship it",
  ask: "decide",
  question: "Should the team post twice a day this week?",
  contextLinks: [],
  owner: { kind: "assignment", assignmentId: "as_b", personaName: "Builder", label: "Builder" },
  decidable: true,
  ...over,
});
const draw = () =>
  render(
    <MemoryRouter>
      <WaitingCard item={ask()} />
    </MemoryRouter>,
  );
const scope = () => document.querySelector("[data-card-slot='ask:wj_1']") as HTMLElement;

describe("E948-S307 a card folds to its title line and stays folded", () => {
  it("starts expanded with a Collapse control flush at the end of its top line (vn_7b0b506a)", async () => {
    vi.spyOn(api, "listCardFolds").mockResolvedValue({ folded: [] });
    draw();
    const btn = screen.getByTestId("card-fold");
    expect(btn.textContent).toContain("Collapse");
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    // E948-S307 round 2 (vn_7b0b506a: "Put it on the top line, please"): the About line, never the meta line under it
    const top = btn.closest("[data-card-top]") as HTMLElement;
    expect(top).toBeTruthy();
    expect(top.querySelector("[data-card-about]")).toBeTruthy();
    expect(top.lastElementChild).toBe(btn);
    expect(btn.closest("[data-card-meta]")).toBeNull();
    expect(scope().hasAttribute("data-card-folded")).toBe(false);
    // the title line is the one kept when folded
    expect(screen.getByTestId("ask-lead").classList.contains("card-fold-title")).toBe(true);
  });

  it("Collapse folds it at once and writes it to the console; Expand opens it again", async () => {
    vi.spyOn(api, "listCardFolds").mockResolvedValue({ folded: [] });
    const write = vi.spyOn(api, "setCardFold").mockImplementation(async (slot, folded) => ({ slot, folded, at: "2026-12-08T16:00:00Z" }));
    draw();
    await act(async () => fireEvent.click(screen.getByTestId("card-fold")));
    expect(scope().hasAttribute("data-card-folded")).toBe(true);
    expect(screen.getByTestId("card-fold").textContent).toContain("Expand");
    expect(write).toHaveBeenLastCalledWith("ask:wj_1", true);
    await act(async () => fireEvent.click(screen.getByTestId("card-fold")));
    expect(scope().hasAttribute("data-card-folded")).toBe(false);
    expect(write).toHaveBeenLastCalledWith("ask:wj_1", false);
  });

  it("a fold made on another device draws folded after a reload", async () => {
    vi.spyOn(api, "listCardFolds").mockResolvedValue({ folded: [{ slot: "ask:wj_1", at: "2026-12-08T16:00:00Z" }] });
    draw();
    await waitFor(() => expect(scope().hasAttribute("data-card-folded")).toBe(true));
    expect(screen.getByTestId("card-fold").getAttribute("aria-expanded")).toBe("false");
  });

  it("a failed write puts the card back as it was", async () => {
    vi.spyOn(api, "listCardFolds").mockResolvedValue({ folded: [] });
    vi.spyOn(api, "setCardFold").mockRejectedValue(new Error("offline"));
    draw();
    await act(async () => fireEvent.click(screen.getByTestId("card-fold")));
    await waitFor(() => expect(scope().hasAttribute("data-card-folded")).toBe(false));
  });

  it("the fold only hides the card body: About, meta and title lines stay (polish.css)", () => {
    const css = fs.readFileSync(path.join(__dirname, "..", "polish.css"), "utf8");
    expect(css).toMatch(/\[data-card-folded\] :has\(> \[data-card-meta\]\) > :not\(\[data-card-top\], \[data-card-about\], \[data-card-meta\], \.card-fold-title\) \{ display: none/);
  });

  // E948-S308 (the owner 8 Dec 17:48Z: "the entire top line If I click it it expands or collapses")
  it("a click anywhere on the top line folds and opens the card, not only on Expand", async () => {
    vi.spyOn(api, "listCardFolds").mockResolvedValue({ folded: [] });
    const write = vi.spyOn(api, "setCardFold").mockImplementation(async (slot, folded) => ({ slot, folded, at: "2026-12-08T18:30:00Z" }));
    draw();
    const top = document.querySelector("[data-card-top]") as HTMLElement;
    expect(top.hasAttribute("data-fold-band")).toBe(true);
    await act(async () => fireEvent.click(screen.getByTestId("card-about")));
    expect(scope().hasAttribute("data-card-folded")).toBe(true);
    expect(write).toHaveBeenLastCalledWith("ask:wj_1", true);
    await act(async () => fireEvent.click(top));
    expect(scope().hasAttribute("data-card-folded")).toBe(false);
    // the control itself toggles once, never twice (its click does not also count as the band's)
    await act(async () => fireEvent.click(screen.getByTestId("card-fold")));
    expect(scope().hasAttribute("data-card-folded")).toBe(true);
    expect(write).toHaveBeenCalledTimes(3);
  });

  it("a link on the top line keeps its own click and folds nothing", async () => {
    vi.spyOn(api, "listCardFolds").mockResolvedValue({ folded: [] });
    vi.spyOn(api, "setCardFold").mockImplementation(async (slot, folded) => ({ slot, folded, at: "2026-12-08T18:30:00Z" }));
    draw();
    const top = document.querySelector("[data-card-top]") as HTMLElement;
    const a = document.createElement("a");
    a.href = "#x";
    a.textContent = "a link";
    top.firstElementChild!.appendChild(a);
    await act(async () => fireEvent.click(a));
    expect(scope().hasAttribute("data-card-folded")).toBe(false);
  });

  it("keyboard and screen reader keep one toggle: the band adds no focus stop or role", () => {
    vi.spyOn(api, "listCardFolds").mockResolvedValue({ folded: [] });
    draw();
    const top = document.querySelector("[data-card-top]") as HTMLElement;
    expect(top.getAttribute("tabindex")).toBeNull();
    expect(top.getAttribute("role")).toBeNull();
    expect(top.querySelectorAll("[aria-expanded]").length).toBe(1);
  });

  it("a card with no About line: its meta line is the top line and toggles it", async () => {
    vi.spyOn(api, "listCardFolds").mockResolvedValue({ folded: [] });
    vi.spyOn(api, "setCardFold").mockImplementation(async (slot, folded) => ({ slot, folded, at: "2026-12-08T18:30:00Z" }));
    render(
      <MemoryRouter>
        <FoldScope slot="t:1">
          <div>
            <CardMeta kind="Decision">plain words</CardMeta>
            <p>body</p>
          </div>
        </FoldScope>
      </MemoryRouter>,
    );
    const meta = document.querySelector("[data-card-meta]") as HTMLElement;
    expect(meta.hasAttribute("data-fold-band")).toBe(true);
    await act(async () => fireEvent.click(meta));
    expect(document.querySelector("[data-card-slot='t:1']")!.hasAttribute("data-card-folded")).toBe(true);
  });
});
