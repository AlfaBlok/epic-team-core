// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/api";
import { logTabWheel, PersonaLogTab, StepLabelQueue, withoutCodes } from "./personaLogTab";

// the owner, 24 Nov 05:11Z: "I want to see a list of all the things that happened that I didn't necessarily
// articulate ... we should be able to label, was this ... a correct one or an incorrect one?"
const step = (id: string, asked: boolean, label?: "correct" | "incorrect") => ({
  id: `run_${id}0000000-0000-0000-0000-000000000000`, at: "2026-11-24T04:00:00Z", persona: "Delivery Manager", worker: false,
  objective: "alignment", kr: "No card of mine was lost", row: "E907-S3", from: "Cards reach his inbox", did: `did ${id}`, why: "", asked, outcome: "progressed", ...(label ? { label } : {}),
});

describe("a wheel's Log tab", () => {
  afterEach(() => (cleanup(), vi.restoreAllMocks()));

  it("opens on the count of correct steps nobody asked for, lists the chosen ones, and labels one in one tap", async () => {
    vi.spyOn(api, "getPersonaLog").mockResolvedValue({ wheel: "alignment", days: 7, file: "docs/persona-log", steps: [step("a", false, "correct"), step("b", false), step("c", true)], counts: { steps: 3, unasked: 2, correct: 1, incorrect: 0, unlabelled: 1 } });
    const label = vi.spyOn(api, "labelStep").mockResolvedValue({ id: "x", label: "incorrect" });
    render(<PersonaLogTab wheel="alignment" />);
    expect((await screen.findByTestId("persona-log-answer")).textContent).toContain("1 correct step nobody asked for");
    expect(screen.getAllByTestId("persona-step").map((s) => s.getAttribute("data-asked"))).toEqual(["false", "false"]);
    fireEvent.click(screen.getAllByTestId("label-incorrect")[1]!);
    await waitFor(() => expect(label).toHaveBeenCalledWith(step("b", false).id, "incorrect"));
    expect(screen.getAllByTestId("persona-step")[1]!.getAttribute("data-label")).toBe("incorrect");
    fireEvent.click(screen.getByRole("tab", { name: /Every step/ }));
    expect(screen.getAllByTestId("persona-step")).toHaveLength(3);
  });

  // his answer to the labelling ask, 6 Dec: "Impossible to understand. It uses a lot of codes, and it's
  // just impossible to understand for a human." Each step reads as one plain sentence; codes only in the hover.
  it("shows each step's plain sentence, never a code, and keeps the report in the hover", async () => {
    const plain = { ...step("p", false), did: "E907-S67 landed (worker run_00000001): 9 of 11 held Mac tickets pass", plain: "Fixed nine of eleven blocked Mac tasks." };
    const raw = { ...step("q", false), did: "HD-S904 started on seat13 (run_00000002), page docs/status/x/page.md live at 1a2b3c4d" };
    vi.spyOn(api, "getPersonaLog").mockResolvedValue({ wheel: "w", days: 7, file: "docs/persona-log", steps: [plain, raw], counts: { steps: 2, unasked: 2, correct: 0, incorrect: 0, unlabelled: 2 } });
    render(<PersonaLogTab wheel="w" />);
    const words = await screen.findAllByTestId("persona-step-words");
    expect(words[0]!.textContent).toBe("Fixed nine of eleven blocked Mac tasks.");
    expect(words[0]!.getAttribute("title")).toContain("E907-S67");
    expect(words[1]!.textContent).toBe("started on seat13, page live at");
    const shown = screen.getByTestId("persona-log-steps").textContent ?? "";
    expect(shown).not.toMatch(/E\d+-S\d+|HD-S|run_|E907/);
  });

  it("takes codes out of a line without eating words", () => {
    expect(withoutCodes("Wrote the decade plan (E907-S350, vn_00000000) [console: x]")).toBe("Wrote the decade plan");
  });

  // an ask that points at the Log tab: the card labels the steps in place, one at a time.
  it("finds the objective from an ask's Log tab link", () => {
    expect(logTabWheel(undefined, "1 open https://cloud.epicteam.app/sets/epicteam-multitenant?tab=log signed in")).toBe("epicteam-multitenant");
    expect(logTabWheel("https://cloud.epicteam.app/sets/x?tab=plan")).toBeUndefined();
  });

  it("on his inbox card: one step the team chose at a time, the same two buttons, then the next", async () => {
    vi.spyOn(api, "getPersonaLog").mockResolvedValue({ wheel: "w", days: 7, file: "docs/persona-log", steps: [step("a", false, "correct"), step("b", true), step("c", false), step("d", false)], counts: { steps: 4, unasked: 3, correct: 1, incorrect: 0, unlabelled: 2 } });
    const label = vi.spyOn(api, "labelStep").mockResolvedValue({ id: "x", label: "correct" });
    render(<StepLabelQueue wheel="w" />);
    expect((await screen.findByTestId("step-label-count")).textContent).toBe("1 of 10 labelled");
    expect(screen.getByTestId("step-label-next").textContent).toContain("did c");
    fireEvent.click(screen.getByTestId("label-correct"));
    await waitFor(() => expect(label).toHaveBeenCalledWith(step("c", false).id, "correct"));
    await waitFor(() => expect(screen.getByTestId("step-label-count").textContent).toBe("2 of 10 labelled"));
    expect(screen.getByTestId("step-label-next").textContent).toContain("did d");
    fireEvent.click(screen.getByTestId("label-incorrect"));
    await waitFor(() => expect(label).toHaveBeenCalledWith(step("d", false).id, "incorrect"));
    expect(screen.getByTestId("step-label-queue").textContent).toContain("No step waits for your tap");
    fireEvent.click(screen.getByTestId("step-label-undo"));
    await waitFor(() => expect(label).toHaveBeenLastCalledWith(step("d", false).id, "clear"));
    expect(screen.getByTestId("step-label-next").textContent).toContain("did d");
  });
});
