// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { DirectoryBody, objectiveEntries, sidebarEntries, socialHref, TopCall } from "./PhoneDirectory";
import { sidebarObjectives } from "@/components/goalRing";
import { appObjectives } from "@/components/campaignHome";
import type { ScorecardNode } from "@/api/pursuit-types";

// the owner asked why a directory did not match its own objectives: the directory is the app's sidebar, line for line: one source, one manager per sidebar
// entry, nothing else. The Team desk partner is the phone at the top.

afterEach(cleanup);

const node = (id: string, name: string, over: Partial<ScorecardNode> = {}): ScorecardNode =>
  ({ id, kind: "pursuit", name, greens: 1, total: 4, state: "red", spines: [], children: [], rows: [], ...over }) as ScorecardNode;

describe("the phone directory", () => {
  it("console skin: one line per sidebar entry, in the sidebar's order (groups first), folded ones left out like the sidebar", () => {
    const nodes = [
      node("acme-live", "Acme: Launch Acme", { group: "business" } as Partial<ScorecardNode>),
      node("one-offs", "Hub: Handle one-offs", { foldedInto: "alignment" } as Partial<ScorecardNode>),
      node("hub-launch", "Hub: Launch Hub", { greens: 1, total: 16, group: "central" } as Partial<ScorecardNode>),
      node("old", "Old: Parked one", { parked: true }),
    ];
    const e = objectiveEntries(nodes);
    expect(e.map((x) => x.key)).toEqual(sidebarObjectives(nodes).map((n) => n.id));
    expect(e.map((x) => x.who)).toEqual(["Launch Hub manager", "Launch Acme manager", "Parked one manager"]);
    expect(e[0]).toMatchObject({ title: "Hub: Launch Hub", about: "1 of 16 key results green", href: "/sets/hub-launch?call=1", light: "red" });
  });

  it("social skin: the objectives its config names (apps), the same list its sidebar draws, each on its objective page", () => {
    const nodes = [node("acme-live", "Acme: Launch Acme", { apps: ["social"] } as Partial<ScorecardNode>), node("other", "Other: Do another thing"), node("hub-van", "Hub: Market the van", { apps: ["social"] } as Partial<ScorecardNode>)];
    const side = appObjectives(nodes, "social");
    const e = sidebarEntries(side, socialHref(true));
    expect(e.map((x) => x.key)).toEqual(["acme-live", "hub-van"]);
    expect(e.map((x) => x.href)).toEqual(["/sets/acme-live?call=1", "/sets/hub-van?call=1"]);
  });

  it("social skin with no configured objectives: its campaigns, each on its chat with the call starting, inside the app", () => {
    const e = sidebarEntries([node("ms_1", "Acme testers")], socialHref(false));
    expect(e[0]).toMatchObject({ key: "ms_1", who: "Acme testers manager", href: "/milestones/ms_1?tab=chat&call=1" });
    expect(e[0].href).toMatch(/^\/[^/]/);
  });

  it("draws only the sidebar's entries, the full name never cut, and names the phone at the top for the Team desk", () => {
    render(
      <MemoryRouter>
        <DirectoryBody entries={objectiveEntries([node("a", "Hub: Market the long named product, the long name kept whole")])} />
      </MemoryRouter>,
    );
    const calls = screen.getAllByTestId("directory-call");
    expect(calls).toHaveLength(1);
    expect(calls[0].getAttribute("href")).toBe("/sets/a?call=1");
    expect(screen.getAllByTestId("directory-entry")[0].getAttribute("data-set")).toBe("a");
    expect(screen.getAllByTestId("directory-title")[0].textContent).toBe("Hub: Market the long named product, the long name kept whole");
    expect(screen.getByTestId("directory-count").textContent).toContain("The phone at the top calls your Team desk partner");
  });

  it("the phone at the top calls the Team desk partner in the same app", () => {
    render(
      <MemoryRouter>
        <TopCall />
      </MemoryRouter>,
    );
    const a = screen.getByTestId("topbar-call");
    expect(a.getAttribute("href")).toBe("/chat?call=partner");
    expect(a.getAttribute("aria-label")).toBe("Call your Team desk partner");
  });
});
