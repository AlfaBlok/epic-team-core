// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { api } from "@/api";
import type { ScorecardNode, ScorecardsBody } from "@/api/pursuit-types";
import { APP_OBJECTIVE_TABS, GoalSetPage, campaignByRepo, campaignOfObjective } from "@/components/goalSets";
import { SCORECARD_PATH } from "@/lib/scorecards";
import { SKINS, SkinProvider } from "@/lib/skin";
import { WHEEL_TABS } from "@/lib/wheelTabs";

// his chat 3 Dec (4th screenshot): the social product's Launch EpicTeam objective showed the team product's
// Blueprint and Plan, and its tabs errored. Each app shows the chapters its own graph file names, never the other's.
const LAUNCH: ScorecardNode = {
  id: "epicteam-launch",
  kind: "pursuit",
  name: "EpicTeam: Launch EpicTeam",
  rank: 1,
  greens: 0,
  total: 1,
  milestoneId: "ms_home",
  spines: [],
  rows: [{ label: "Something counted", state: "red", value: "0", kind: "check" }],
  children: [
    { id: "epicteam-launch~a", kind: "epic", name: "a", greens: 0, total: 0, spines: [], rows: [], children: [], milestoneId: "ms_other" } as unknown as ScorecardNode,
    { id: "epicteam-launch~b", kind: "epic", name: "b", greens: 0, total: 0, spines: [], rows: [], children: [], milestoneId: "ms_campaign" } as unknown as ScorecardNode,
  ],
};
const BODY: ScorecardsBody = { nodes: [LAUNCH], spineInfo: {} };

beforeEach(() => {
  vi.spyOn(api, "listScorecards").mockResolvedValue(BODY);
  vi.spyOn(api, "listStatus").mockResolvedValue({ milestones: [], items: [], needsYou: 0, at: "2026-12-03T12:00:00Z" } as never);
  vi.spyOn(api, "listPursuits").mockResolvedValue({ staleDays: 3, pursuits: [] } as never);
  vi.spyOn(api, "listReviewItems").mockResolvedValue([] as never);
  vi.spyOn(api, "listCampaigns").mockResolvedValue({ campaigns: [] } as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const open = (url: string, social: boolean) =>
  render(
    <SkinProvider skin={social ? SKINS.social : SKINS.console}>
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path={SCORECARD_PATH} element={<GoalSetPage />} />
        </Routes>
      </MemoryRouter>
    </SkinProvider>,
  );
const tabsShown = () => screen.getAllByTestId(/^set-tab-/).map((t) => t.getAttribute("data-testid")!.replace(/^set-tab-/, ""));

describe("each app shows its own chapters on an objective", () => {
  it("the two lists are the campaign's and the objective's chapters, in their order", () => {
    expect(APP_OBJECTIVE_TABS.social.map((t) => t.id)).toEqual(WHEEL_TABS.campaign.map((t) => t.id));
    expect(APP_OBJECTIVE_TABS.team.map((t) => t.id)).toEqual(WHEEL_TABS.objective.map((t) => t.id));
  });

  it("the social product shows its own chapters, never Blueprint", async () => {
    open("/sets/epicteam-launch", true);
    await screen.findByTestId("set-tabs");
    expect(tabsShown()).toEqual(WHEEL_TABS.campaign.map((t) => t.id));
    expect(screen.queryByTestId("set-tab-blueprint")).toBeNull();
  });

  it("the team product keeps its own, Blueprint among them", async () => {
    open("/sets/epicteam-launch", false);
    await screen.findByTestId("set-tabs");
    expect(tabsShown()).toEqual(WHEEL_TABS.objective.map((t) => t.id));
  });

  it("an EpicTeam-only tab asked in the social product opens Key results there", async () => {
    open("/sets/epicteam-launch?tab=blueprint", true);
    await screen.findByTestId("set-tabs");
    expect(screen.getByTestId("set-tab-table").getAttribute("aria-current")).toBe("page");
  });

  // his words 3 Dec ("make every chapter work in every product"): a chapter the objective has itself shows the objective's
  // own content when no campaign here holds it; only a campaign's own chapter (Benefits, Product…) says it has none.
  it("a chapter the objective has itself shows the objective's own when no campaign here holds it", async () => {
    open("/sets/epicteam-launch?tab=context", true);
    expect(await screen.findByTestId("set-context")).toBeTruthy();
    expect(screen.queryByTestId("objective-no-campaign")).toBeNull();
  });

  it("a social chapter with no campaign in this workspace says so, never an error", async () => {
    open("/sets/epicteam-launch?tab=benefits", true);
    expect((await screen.findByTestId("objective-no-campaign")).textContent).toMatch(/no campaign in this workspace yet/);
  });
});

describe("the campaign an objective names in this workspace", () => {
  it("is its own milestone when that has a live card here, else the first epic's that does", () => {
    expect(campaignOfObjective(LAUNCH, new Set(["ms_campaign"]))).toBe("ms_campaign");
    expect(campaignOfObjective(LAUNCH, new Set(["ms_home", "ms_campaign"]))).toBe("ms_home");
    expect(campaignOfObjective(LAUNCH, new Set())).toBeUndefined();
  });
  it("is the live card of an epic's repo when the read carries no milestone on it", () => {
    const bare = { milestoneId: "ms_home", children: [{ id: "goal-1~team-campaign:docs/spines/root.md", milestoneId: undefined } as unknown as ScorecardNode] };
    const byRepo = campaignByRepo([
      { repo: "team-campaign", milestoneId: "ms_old", retired: true },
      { repo: "team-campaign", milestoneId: "ms_named", campaign: { code: "C1" } },
      { repo: "team-campaign", milestoneId: "ms_repo" },
    ]);
    expect(byRepo.get("team-campaign")).toBe("ms_repo");
    expect(campaignOfObjective(bare, new Set(), byRepo)).toBe("ms_repo");
    expect(campaignOfObjective(bare, new Set(), new Map())).toBeUndefined();
  });
});
