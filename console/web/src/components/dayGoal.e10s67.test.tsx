// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { api } from "@/api";
import type { DayGoalBody } from "@/api/client";
import { DayGoalCard } from "@/components/dayGoal";

// E907-S67, his note e-b6bad4 (4 Dec): "Can we support this natively? Like, this is like the daily standup."
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const day: DayGoalBody = {
  today: "2026-12-04",
  current: { date: "2026-12-04", day: 22, items: [{ text: "Set up Acme Clinic" }, { text: "My onboarding" }, { text: "The UX crank" }, { text: "The landing crank" }], setAt: "2026-12-04T11:06:51Z", setBy: "Sam" },
  history: [],
};

describe("today's goal on Home", () => {
  it("shows the day, each item to tick, and ticks one", async () => {
    vi.spyOn(api, "getDayGoal").mockResolvedValue(day);
    const tick = vi.spyOn(api, "tickDayGoal").mockResolvedValue(day);
    render(<DayGoalCard />);
    await waitFor(() => expect(screen.getByText("Today, day 22")).toBeTruthy());
    expect(screen.getByText("Friday 4 Dec · 4 of 4 open")).toBeTruthy();
    expect(screen.getByText("The landing crank")).toBeTruthy();
    fireEvent.click(screen.getByTestId("day-goal-tick-1"));
    await waitFor(() => expect(tick).toHaveBeenCalledWith(1, true));
  });
  it("with no goal for today it asks for one, one per line", async () => {
    vi.spyOn(api, "getDayGoal").mockResolvedValue({ today: "2026-12-05", current: null, history: [{ ...day.current!, endedAt: "x", end: "closed", endedBy: "day end" }] });
    const set = vi.spyOn(api, "setDayGoal").mockResolvedValue(day);
    render(<DayGoalCard />);
    await waitFor(() => expect(screen.getByTestId("day-goal-form")).toBeTruthy());
    expect((screen.getByTestId("day-goal-day") as HTMLInputElement).value).toBe("23");
    fireEvent.change(screen.getByTestId("day-goal-text"), { target: { value: "Landing\n\nEmails" } });
    fireEvent.click(screen.getByTestId("day-goal-save"));
    await waitFor(() => expect(set).toHaveBeenCalledWith({ items: ["Landing", "Emails"], day: 23 }));
  });
});
