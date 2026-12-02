// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/api", () => ({
  apiMode: "mock",
  api: {
    getEngineShare: () =>
      Promise.resolve({
        answer: "1 of 2 products run on 80% or more of the shared engine",
        n: 1,
        of: 2,
        target: 0.8,
        rule: "kernel parts on the engine out of all of them",
        tests: { objective: "It has an objective in his list." },
        measuredAt: "2026-11-29T10:00Z",
        products: [
          { id: "a", name: "Team", on: 7, of: 7, share: 1, parts: [{ id: "objective", name: "Objective", on: true, why: "EpicTeam: Get to MVP" }], outside: [], repos: [] },
          { id: "z", name: "Acme", on: 5, of: 7, share: 0.71, parts: [{ id: "objective", name: "Objective", on: false, why: "none" }], outside: ["acme/Dockerfile"], repos: ["acme"] },
        ],
      }),
  },
}));

import { EngineSharePage } from "./EngineShare";

describe("Engine share", () => {
  it("answers first, then one bar and one box per product with what it runs outside", async () => {
    render(<MemoryRouter><EngineSharePage /></MemoryRouter>);
    expect((await screen.findByTestId("engine-share-answer")).textContent).toContain("1 of 2 products run on 80% or more of the shared engine");
    expect(screen.getByTestId("page-trail").textContent).toContain("Menu›Tools›Engine share");
    expect(screen.getByTestId("page-trail-objective").querySelector("a")?.getAttribute("href")).toBe("/pursuits/one-engine");
    expect(screen.getAllByTestId("engine-share-bar")).toHaveLength(2);
    expect(screen.getAllByTestId("engine-share-product")).toHaveLength(2);
    expect(screen.getByText("acme/Dockerfile")).toBeTruthy();
    expect(screen.getByTestId("engine-share-how").textContent).toContain("It has an objective in his list.");
  });
});
