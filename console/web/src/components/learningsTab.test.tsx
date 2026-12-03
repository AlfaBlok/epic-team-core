// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/api";
import type { AgentLearning } from "@/api/totem-types";
import { LearningsTab } from "./learningsTab";

// the owner (e-25438b, 3 Dec): "Before and after, and then the thing has learned." Every agent is born with a
// Learnings chapter; the tab shows the wheel's agents and what each learned, newest first.
const agent = (agent: string, onWheel: boolean, lines: AgentLearning[], kind: "persona" | "voice" = "persona") => ({
  agent, name: agent, kind, file: `docs/learnings/agents/${agent}.md`, born: true, onWheel, lines,
});

describe("a wheel's Learnings tab", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("opens on the count, lists this wheel's agents with each line and its source, and every agent one tap away", async () => {
    vi.spyOn(api, "getLearnings").mockResolvedValue({
      wheel: "one-engine", dir: "docs/learnings/agents", born: 3, lines: 2,
      agents: [agent("delivery-manager", true, [{ at: "2026-12-03", text: "Ask before promising a Friday", from: "E907-S3" }]), agent("senior-advisor", true, []), agent("north-receptionist", false, [{ at: "2026-12-03", text: "Maria prefers Fridays", from: "call c2" }], "voice")],
    });
    render(<LearningsTab wheel="one-engine" />);
    expect((await screen.findByTestId("learnings-answer")).textContent).toContain("2 agents, 1 learning");
    expect(screen.getAllByTestId("learnings-agent").map((a) => a.getAttribute("data-agent"))).toEqual(["delivery-manager", "senior-advisor"]);
    expect(screen.getByText("Ask before promising a Friday")).toBeTruthy();
    expect(screen.getByText(/from E907-S3/)).toBeTruthy();
    expect(screen.getByText("Nothing learned yet.")).toBeTruthy();
    fireEvent.click(screen.getByTestId("learnings-all"));
    expect(screen.getAllByTestId("learnings-agent")).toHaveLength(3);
    expect(screen.getByText("Voice agent", { exact: false })).toBeTruthy();
  });

  it("shows each learning's check and its before and after, and how many are proven", async () => {
    vi.spyOn(api, "getLearnings").mockResolvedValue({
      wheel: "proof-wheel", dir: "docs/learnings/agents", born: 1, lines: 2,
      agents: [agent("delivery-manager", true, [
        { at: "2026-12-03", text: "Take the next free row code from the pulled ledger", from: "E907-S3",
          check: { kind: "number", cmd: "x | wc -l", expect: "<= 0", state: "passing", since: "2026-12-03T12:00Z" },
          before: { at: "2026-12-02", what: "E907-S4 was given to two rows", link: "https://x/1" },
          after: { at: "2026-12-03", what: "no code given twice since", link: "https://x/2" } },
        { at: "2026-12-03", text: "Name the other row in each brief", from: "E907-S5" },
      ])],
    });
    render(<LearningsTab wheel="proof-wheel" />);
    expect((await screen.findByTestId("learnings-proven")).textContent).toContain("1 proven");
    expect(screen.getByTestId("learnings-proven").textContent).toContain("1 of 2 have a passing check");
    const proofs = screen.getAllByTestId("learning-proof");
    expect(proofs.map((p) => p.getAttribute("data-state"))).toEqual(["passing", "no check"]);
    expect(proofs[0].textContent).toContain("Measured number: passing since 2026-12-03");
    expect(screen.getByText(/E907-S4 was given to two rows/)).toBeTruthy();
    expect(screen.getByText("No check yet")).toBeTruthy();
  });
});
