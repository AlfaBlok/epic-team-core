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

import { Route, Routes } from "react-router-dom";
import { EngineSharePage, EngineShareSection } from "./EngineShare";
import { splitAtShare } from "@/components/blueprint";

describe("Engine share", () => {
  it("is a section of the one blueprint: one line, one bar per product, a short table", async () => {
    render(<MemoryRouter><EngineShareSection /></MemoryRouter>);
    expect((await screen.findByTestId("engine-share-answer")).textContent).toBe("1 of 2 products run on 80% or more of the shared engine.");
    expect(screen.getByTestId("engine-share").id).toBe("engine-share");
    expect(screen.getAllByTestId("engine-share-bar")).toHaveLength(2);
    expect(screen.getAllByTestId("engine-share-product")).toHaveLength(2);
    expect(screen.getAllByTestId("engine-share-product")[1].textContent).toContain("Objective");
    expect(screen.getByTestId("engine-share-how").textContent).toContain("It has an objective in his list.");
  });
  it("the old address leads to that section", () => {
    render(
      <MemoryRouter initialEntries={["/engine-share"]}>
        <Routes>
          <Route path="/engine-share" element={<EngineSharePage />} />
          <Route path="/sets/:id" element={<div data-testid="landed">set</div>} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByTestId("landed")).toBeTruthy();
  });
  it("the blueprint text gives way to the live section at its heading", () => {
    const [a, b] = splitAtShare("# T\n\nx\n## How much of the engine each product runs on\n\npara\n\n## Next\ny\n");
    expect(a).toBe("# T\n\nx\n");
    expect(b).toBe("## Next\ny\n");
    expect(splitAtShare("# T\n")).toEqual(["# T\n", undefined]);
  });
});
