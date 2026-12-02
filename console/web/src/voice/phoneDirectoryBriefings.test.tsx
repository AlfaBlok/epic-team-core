// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { DESK_ENTRY, DirectoryList, sidebarEntries } from "@/voice/PhoneDirectory";
import { newestDigests } from "@/components/briefingsPage";
import type { ScorecardNode } from "@/api/pursuit-types";
import type { TeamCard } from "@/api/teamcard-types";

// His note e-b2cd17, 29 Nov 13:49Z: "the phone directory to have an entry there ... We need briefings to have an
// entry there ... in the inbox, we shouldn't have the briefing"): the directory holds only the two kinds of people of
// the two-calls rule (the Team desk manager first, then one objective manager each), and Briefings shows each objective's newest digest.
const node = (id: string, name: string): ScorecardNode => ({ id, kind: "pursuit", name, headline: name, greens: 1, total: 3, spines: [], children: [], rows: [] }) as unknown as ScorecardNode;

describe("the phone directory", () => {
  it("the Team desk manager first, then one objective manager per sidebar entry, each opening its own call", () => {
    const entries = [DESK_ENTRY, ...sidebarEntries([node("a", "Acme: Get 5 testers"), node("b", "Acme: Launch Acme")], (id) => `/sets/${id}`)];
    expect(entries.map((e) => [e.to, e.href])).toEqual([
      ["desk", "/chat?call=1"],
      ["objective", "/sets/a?call=1"],
      ["objective", "/sets/b?call=1"],
    ]);
    expect(entries[1].who).toBe("Get 5 testers manager");
  });

  it("every Call names whom it calls (the calls check reads data-call-to), and none shows where calls cannot start", () => {
    const entries = [DESK_ENTRY, ...sidebarEntries([node("a", "Acme: Get 5 testers")], (id) => `/sets/${id}`)];
    const { rerender } = render(
      <MemoryRouter>
        <DirectoryList entries={entries} canCall />
      </MemoryRouter>,
    );
    expect(screen.getAllByRole("link").map((a) => a.getAttribute("data-call-to"))).toEqual(["desk", "objective"]);
    rerender(
      <MemoryRouter>
        <DirectoryList entries={entries} canCall={false} />
      </MemoryRouter>,
    );
    expect(screen.queryAllByRole("link")).toHaveLength(0);
  });
});

describe("Briefings", () => {
  it("each objective's newest digest, open or answered; other kinds left out", () => {
    const c = (id: string, scorecard: string, at: string, kind = "digest") => ({ id, kind, scorecard, at, day: at.slice(0, 10), by: "x", title: id }) as unknown as TeamCard;
    const got = newestDigests([c("new", "a", "2026-11-29T06:00:00Z"), c("idea", "a", "2026-11-29T09:00:00Z", "idea")], [c("old", "a", "2026-11-28T06:00:00Z"), c("b1", "b", "2026-11-27T06:00:00Z")]);
    expect(got.get("a")?.id).toBe("new");
    expect(got.get("b")?.id).toBe("b1");
  });
});
