// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BlueprintView, leadDiagram, splitDiagrams } from "@/components/blueprint";
import { OBJECTIVE_TABS } from "@/components/goalSets";

// EpicTeam's Blueprint chapter (his 28 Nov 12:47Z words, ^e-497258), right after Key results.
describe("Blueprint chapter", () => {
  afterEach(cleanup);
  it("is EpicTeam's chapter after Key results", () => {
    expect(OBJECTIVE_TABS.map((t) => t.label).slice(0, 3)).toEqual(["Key results", "Blueprint", "Plan"]);
  });
  it("shows what is built, its hard truths beside its parts", () => {
    render(<BlueprintView data={{ path: "p", present: true, what: "One console.", truths: ["One engine."], parts: ["Console: screens."] }} />);
    expect(screen.getByTestId("blueprint-what").textContent).toBe("One console.");
    expect(screen.getByTestId("blueprint-truths").textContent).toContain("One engine.");
    expect(screen.getByTestId("blueprint-parts").textContent).toContain("Console: screens.");
  });
  it("shows the one blueprint whole, once, when it is the objective's own", () => {
    const text = "# The one blueprint\n\nOne engine.\n\n## Hard truths\n- One engine.\n";
    render(<BlueprintView data={{ path: "docs/blueprint/README.md", present: true, what: "One engine.", truths: ["One engine."], parts: [], engine: { path: "docs/blueprint/README.md", text, own: true } }} />);
    expect(screen.getByTestId("blueprint").dataset.one).toBe("true");
    expect(screen.queryByTestId("blueprint-engine")).toBeNull();
    expect(screen.queryByTestId("blueprint-truths")).toBeNull();
    expect(screen.getByTestId("blueprint").textContent).toContain("The one blueprint");
  });
  // his vn_85fc3d71 (3 Dec): "diagrams in the blueprint that are extremely clear for a human"
  it("draws each diagram line as a picture beside its words", () => {
    const text = "# The one blueprint\n\n## The tree\n![The tree](diagrams/tree.svg)\n\n## The kernel\n![The kernel in two parts](diagrams/kernel.svg)\nTwo parts.\n";
    expect(splitDiagrams(text).map((p) => p.kind)).toEqual(["text", "diagram", "text", "diagram", "text"]);
    render(<BlueprintView data={{ path: "docs/blueprint/README.md", present: true, truths: [], parts: [], engine: { path: "docs/blueprint/README.md", text, own: true } }} />);
    const img = screen.getByTestId("blueprint-diagram").querySelector("img")!;
    expect(img.getAttribute("src")).toBe("/api/blueprint/diagrams/kernel.svg");
    expect(img.getAttribute("alt")).toBe("The kernel in two parts");
    expect(screen.getByTestId("blueprint-diagram").querySelector("figcaption")?.textContent).toBe("The kernel in two parts");
    expect(screen.getByTestId("blueprint").textContent).not.toContain("diagrams/kernel.svg");
  });
  // his chat 15 Dec: "why is the blueprint section in the kernel objective empty?????"
  it("opens on its first diagram, the tree, above the words, with its phone twin", () => {
    const text = "# The one blueprint\n\nOne engine.\n\n## The tree\n![The tree](diagrams/tree.svg)\n\n## The kernel\n![The kernel](diagrams/kernel.svg)\n";
    expect(leadDiagram(text).lead).toEqual({ alt: "The tree", name: "tree.svg" });
    expect(leadDiagram(text).rest).not.toContain("tree.svg");
    expect(leadDiagram("# No pictures\n").lead).toBeUndefined();
    render(<BlueprintView data={{ path: "docs/blueprint/README.md", present: true, truths: [], parts: [], engine: { path: "docs/blueprint/README.md", text, own: true, phones: ["tree.svg"] } }} />);
    const lead = screen.getByTestId("blueprint-lead");
    expect(lead.id).toBe("blueprint-tree");
    const blueprint = screen.getByTestId("blueprint");
    expect(blueprint.firstElementChild?.contains(lead)).toBe(true);
    expect(lead.compareDocumentPosition(screen.getByText("One engine.")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(lead.querySelector("source")?.getAttribute("srcset")).toBe("/api/blueprint/diagrams/tree-phone.svg");
    expect(screen.getByTestId("blueprint-diagram").querySelector("source")).toBeNull();
    expect(screen.getAllByRole("img").filter((i) => i.getAttribute("src")?.endsWith("tree.svg"))).toHaveLength(1);
  });
  it("keeps a diagram line with an unsafe name as text", () => {
    expect(splitDiagrams("![x](diagrams/../a.svg)").map((p) => p.kind)).toEqual(["text"]);
    expect(splitDiagrams("![x](diagrams/a.png)").map((p) => p.kind)).toEqual(["text"]);
    expect(splitDiagrams("![The wheel](diagrams/deck-wheel.webp)")).toEqual([{ kind: "diagram", alt: "The wheel", name: "deck-wheel.webp" }]);
  });
  it("says where it goes when none is written", () => {
    render(<BlueprintView data={{ path: "docs/scorecards/blueprints/x.md", present: false, truths: [], parts: [] }} />);
    expect(screen.getByTestId("blueprint").textContent).toContain("docs/scorecards/blueprints/x.md");
  });
});
