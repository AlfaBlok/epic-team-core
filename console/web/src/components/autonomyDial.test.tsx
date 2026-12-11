// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AutonomyDial, type AutonomyView } from "@/components/autonomyDial";

// The owner's chat 10 Dec 23:30Z: "Can we have this setting in the ui?"): the dial on Settings, 80/20 first.

afterEach(cleanup);

const steps = [
  { id: "80-20", his: 80, team: 20, label: "You direct, we suggest", starts: "Only what you asked.", suggests: "Every idea of its own comes to you as a suggestion card." },
  { id: "50-50", his: 50, team: 50, label: "We also take the next planned step", starts: "Plus the next planned step.", suggests: "A new idea is still a suggestion." },
  { id: "20-80", his: 20, team: 80, label: "We run, you steer", starts: "Also its own ideas.", suggests: "Only money and one-way doors ask first." },
];
const view = (setting: string): AutonomyView => ({ setting, since: "2026-12-11", by: "Sam", settings: steps });

describe("the autonomy dial", () => {
  it("shows the setting in force, 80/20, and the three steps with what each starts", async () => {
    render(<AutonomyDial load={async () => view("80-20")} save={async (s) => view(s)} />);
    expect((await screen.findByTestId("autonomy-now")).textContent).toBe("Now 80/20: your direction / team suggestions, since 2026-12-11.");
    expect((screen.getByTestId("autonomy-80-20").querySelector("input") as HTMLInputElement).checked).toBe(true);
    expect(screen.getByTestId("autonomy-20-80").textContent).toContain("We run, you steer");
  });

  it("turning it saves the step he picked and shows it", async () => {
    const saved: string[] = [];
    render(<AutonomyDial load={async () => view("80-20")} save={async (s) => (saved.push(s), view(s))} />);
    fireEvent.click((await screen.findByTestId("autonomy-50-50")).querySelector("input")!);
    await waitFor(() => expect(screen.getByTestId("autonomy-now").textContent).toMatch(/^Now 50\/50/));
    expect(saved).toEqual(["50-50"]);
  });

  it("a refused save says why and keeps the step in force", async () => {
    render(<AutonomyDial load={async () => view("80-20")} save={async () => Promise.reject(new Error("only Sam turns the dial"))} />);
    fireEvent.click((await screen.findByTestId("autonomy-20-80")).querySelector("input")!);
    expect((await screen.findByTestId("autonomy-error")).textContent).toBe("only Sam turns the dial");
    expect(screen.getByTestId("autonomy-now").textContent).toMatch(/^Now 80\/20/);
  });
});
