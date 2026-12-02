// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { api, type Milestone } from "@/api";
import { OnboardingPanel } from "./social/OnboardingPanel";

/** the Goal specialist's onboarding on a campaign's Key results tab: objective, three key results, one question per chapter. */
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const m = { id: "ms_epic4", title: "Epic launch campaign" } as Milestone;

describe("onboarding panel", () => {
  it("shows the objective and three key results from the voice note, the chapters answered, and asks the next question", async () => {
    render(<MemoryRouter><OnboardingPanel m={m} /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("onboarding-objective-name").textContent).toBe("Notes: Launch Notes on X"));
    expect(screen.getAllByTestId("onboarding-kr")).toHaveLength(3);
    expect(screen.getByTestId("onboarding-steps").textContent).toContain("2 of 3 chapters answered");
    expect(screen.getAllByTestId("onboarding-question").map((q) => q.getAttribute("data-answered"))).toEqual(["yes", "yes", "no"]);
    expect(screen.getByTestId("onboarding-next").getAttribute("data-chapter")).toBe("product");
    expect(screen.getByTestId("onboarding-next").textContent).toContain("What is the thing, in one line");
  });

  it("Send answer posts the answer for that chapter only", async () => {
    const answer = vi.spyOn(api, "answerCampaignOnboarding");
    render(<MemoryRouter><OnboardingPanel m={m} /></MemoryRouter>);
    const box = await screen.findByRole("textbox", { name: "Your answer for Product" });
    fireEvent.change(box, { target: { value: "Notes keeps what you read." } });
    fireEvent.click(screen.getByTestId("onboarding-send"));
    await waitFor(() => expect(answer).toHaveBeenCalled());
    expect(answer.mock.calls[0][1]).toBe("ms_epic4");
    expect(answer.mock.calls[0][2]).toEqual({ chapter: "product", answer: "Notes keeps what you read." });
  });
});

describe("onboarding panel: answer again", () => {
  it("Change on an answered chapter asks that question again", async () => {
    render(<MemoryRouter><OnboardingPanel m={m} /></MemoryRouter>);
    await screen.findByTestId("onboarding-objective-name");
    fireEvent.click(screen.getAllByTestId("onboarding-change")[0]);
    expect(screen.getByTestId("onboarding-next").getAttribute("data-chapter")).toBe("context");
    expect(screen.getByTestId("onboarding-next").textContent).toContain("Answer again");
  });
});

describe("onboarding panel: kept", () => {
  it("keeps the whole first voice note to open, and says every agent is told the chapters", async () => {
    render(<MemoryRouter><OnboardingPanel m={m} /></MemoryRouter>);
    expect((await screen.findByTestId("onboarding-transcript")).textContent).toContain("We want to launch Notes on X.");
    expect(screen.getByTestId("onboarding-chapters-told").textContent).toContain("told these chapters when it starts");
  });
});
