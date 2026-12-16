// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BlueprintMotionBox, BlueprintView, ago, leadDiagram, splitDiagrams, splitSections } from "@/components/blueprint";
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
  // his ask 15 Dec: "mark ... its section with a label that says whether this is live, this is pl[anned]"
  it("labels each section live, in progress or planned, the read first", () => {
    const text = "# The one blueprint\n\nOne engine.\n\n## The tree\nA tree.\n\n## Tactics\nT.\n\n## Hard truths\n- H\n";
    expect(splitSections(text).map((p) => (p.kind === "heading" ? p.title : "text"))).toEqual(["text", "The tree", "text", "Tactics", "text", "Hard truths", "text"]);
    expect(splitSections("```\n## not a heading\n```\n").map((p) => p.kind)).toEqual(["text"]);
    const sections = [
      { heading: "The tree", label: "in progress" as const, why: "R7 amber, in work" },
      { heading: "Tactics", label: "planned" as const, why: "step 9 not built" },
      { heading: "Hard truths", label: "live" as const, why: "rules every wake reads" },
    ];
    const read = { line: "Delivering, with 1 deviation: 1 of 3 sections live", deviations: [{ gap: "R6", claim: "Everyone reads the same place", section: "The tree", verdict: "call" }] };
    render(<BlueprintView data={{ path: "docs/blueprint/README.md", present: true, truths: [], parts: [], engine: { path: "docs/blueprint/README.md", text, own: true, sections, read } }} />);
    const got = screen.getAllByTestId("blueprint-section").map((s) => [s.textContent?.split(/Live|In progress|Planned/)[0], s.dataset.label]);
    expect(got).toEqual([["The tree", "in progress"], ["Tactics", "planned"], ["Hard truths", "live"]]);
    expect(screen.getAllByTestId("blueprint-label").map((l) => l.textContent)).toEqual(["In progress", "Planned", "Live"]);
    expect(screen.getByTestId("blueprint-read").textContent).toContain("Delivering, with 1 deviation");
    expect(screen.getByTestId("blueprint-read").textContent).toContain("Everyone reads the same place · in The tree · waits on your call");
    expect(screen.getByTestId("blueprint").firstElementChild?.getAttribute("data-testid")).toBe("blueprint-read");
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
    expect(lead.firstElementChild?.tagName).toBe("FIGCAPTION");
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
  // Round 2 of the labels, his note 15 Dec: "Is shit moving forward? Yes or no man?"
  it("answers whether it moves first, then his decisions, then each gap with its ticket now", () => {
    const now = Date.parse("2026-12-16T00:00:00Z");
    const motion = {
      at: "2026-12-16T00:00:00.000Z",
      answer: "partly" as const,
      counts: { moving: 1, you: 1, still: 0, hollow: 1, none: 0 },
      gaps: [
        { gap: "R3", name: "Closed but open", status: "hollow" as const, decision: null, tickets: [{ code: "E901-S3", state: "closed" as const, worker: false, last: { text: "approved", at: "2026-12-13T00:00:00Z" } }] },
        { gap: "R1", name: "Moves now", status: "moving" as const, decision: null, tickets: [{ code: "E901-S1", state: "in work" as const, worker: true, last: { text: "built it", at: "2026-12-15T22:00:00Z" } }] },
        { gap: "R4", name: "Pages in one tree", status: "you" as const, decision: "Count only loose pages? We recommend yes.", tickets: [] },
      ],
    };
    render(<BlueprintMotionBox motion={{ ...motion, closed: [{ gap: "W", name: "Each app runs at least one of four ways" }] }} now={now} />);
    expect(screen.getByTestId("blueprint-closed").textContent).toBe("Closed: 1Each app runs at least one of four ways");
    expect(screen.getByTestId("blueprint-motion-answer").textContent).toBe("Is it moving? Partly: 1 of 3 gaps have work moving right now.");
    expect(screen.getByTestId("blueprint-motion-workers").textContent).toBe("A worker is on it right now: Moves now.");
    expect(screen.getByTestId("blueprint-decisions").textContent).toContain("Your decisions: 1");
    expect(screen.getByTestId("blueprint-decisions").textContent).toContain("Pages in one tree. Count only loose pages? We recommend yes.");
    const rows = screen.getAllByTestId("blueprint-gap");
    expect(rows.map((r) => r.dataset.status)).toEqual(["you", "moving", "hollow"]);
    expect(rows[1].textContent).toContain("E901-S1 · in work · a worker on it now · last change 2 h ago: built it");
    expect(rows[1].textContent).toContain("Your decision: none");
    expect(rows[0].textContent).toContain("Nobody works on it yet.");
    expect(screen.getByTestId("blueprint-motion").textContent).not.toMatch(/customer mode/i);
    expect(ago("2026-12-13T00:00:00Z", now)).toBe("3 days ago");
  });
  it("opens on the motion box, not the old read, when the motion is there", () => {
    const text = "# B\n\n## The tree\nWords.\n";
    const sections = [{ heading: "The tree", label: "in progress" as const, why: "R6 red, waits on your call", gaps: ["R6"] }];
    const motion = { at: "2026-12-16T00:00:00Z", answer: "no" as const, counts: { moving: 0, you: 1, still: 0, hollow: 0, none: 0 }, gaps: [{ gap: "R6", name: "Every agent reads one place", status: "you" as const, decision: "Merge it? We recommend yes.", tickets: [] }] };
    render(<BlueprintView data={{ path: "docs/blueprint/README.md", present: true, truths: [], parts: [], engine: { path: "docs/blueprint/README.md", text, own: true, sections, read: { line: "Delivering", deviations: [] }, motion } }} />);
    expect(screen.queryByTestId("blueprint-read")).toBeNull();
    expect(screen.getByTestId("blueprint").firstElementChild?.getAttribute("data-testid")).toBe("blueprint-motion");
    expect(screen.getByTestId("blueprint-section-gaps").textContent).toBe("Still open here: Every agent reads one place (waits on you)");
    expect(screen.getByTestId("blueprint").textContent).not.toContain("R6 red");
  });
});
