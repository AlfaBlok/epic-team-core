// @vitest-environment jsdom
import { forgetWorld } from "@/lib/useSocial";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { api, type Milestone } from "@/api";
import { mockCampaignCard } from "@/api/mockCampaigns";
import type { CampaignCard } from "@/api/campaign-types";
import { TeamPage } from "@/pages/Team";
import { SidebarNav } from "@/components/Layout";
import { HomePage } from "@/components/homeView";
import { ProjectProvider } from "@/lib/project";
import { SKINS, SkinProvider, type Skin } from "@/lib/skin";

// "we should have home, and the team is by
// default all projects always... and chat... And then we see the campaigns very quickly, and then all the widgets, I think,
// are after the campaigns... the campaigns belong to specific projects".

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
beforeEach(() => (localStorage.clear(), forgetWorld()));
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const ms = (id: string, title: string, repo: string, bigRoot?: number) =>
  ({ id, title, repo, path: `docs/spines/${id}.md`, owner: "Sam", paused: false, status: "active", createdAt: "2026-11-01T00:00:00Z", ...(bigRoot ? { bigRoot } : {}) }) as unknown as Milestone;
const card = (repo: string, milestoneId: string, title: string): CampaignCard => ({ ...mockCampaignCard(), repo, milestoneId, title, campaign: { code: milestoneId, name: title, path: "p", platform: null, period: null } }) as CampaignCard;

beforeEach(() => {
  vi.spyOn(api, "listMilestones").mockResolvedValue([
    ms("m-z2", "Day in the life on Reddit", "social", 2),
    ms("m-e1", "Epic launch", "brand-campaign", 3),
    ms("m-z1", "Memory testers", "social", 1),
    ms("m-z3", "Old Memory idea", "social"),
  ]);
  vi.spyOn(api, "listCampaigns").mockResolvedValue({
    tenantId: "social",
    campaigns: [card("social", "m-z1", "Memory testers"), card("social", "m-z2", "Day in the life on Reddit"), card("social", "m-z3", "Old Memory idea"), card("brand-campaign", "m-e1", "Epic launch")],
  });
});

function Where() {
  return <div data-testid="where">{useLocation().search}</div>;
}
const at = (ui: React.ReactNode, path = "/", skin: Skin = SKINS.social) =>
  render(
    <SkinProvider skin={skin}>
      <MemoryRouter initialEntries={[path]}>
        <ProjectProvider>
          {ui}
          <Where />
        </ProjectProvider>
      </MemoryRouter>
    </SkinProvider>,
  );
const names = (el: HTMLElement) => within(el).queryAllByTestId("campaign-name").map((n) => n.textContent);

describe("T60-S10 the SocialApp home: Home first, campaigns by project, widgets after", () => {
  it("opens on every project's campaigns, each under its project, pinned first in his order, before the inbox and the widgets", async () => {
    at(<TeamPage />);
    expect(await screen.findByRole("heading", { name: "Home" })).toBeTruthy();
    const memory = await screen.findByTestId("campaigns-of-social");
    await waitFor(() => expect(names(memory)).toEqual(["Memory testers", "Day in the life on Reddit", "Old Memory idea"]));
    expect(within(memory).getAllByTestId("milestone-card").map((c) => c.dataset.pinned)).toEqual(["yes", "yes", "no"]);
    expect(names(screen.getByTestId("campaigns-of-brand-campaign"))).toEqual(["Epic launch"]);
    // the campaigns come before the inbox (Blocked, review) and the widgets
    const campaigns = screen.getByTestId("project-campaigns");
    const blocked = await screen.findByText(/^Blocked on you/);
    expect(campaigns.compareDocumentPosition(blocked) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a project link narrows the home to that project; All projects brings every one back", async () => {
    at(<TeamPage />, "/?project=brand-campaign");
    await screen.findByTestId("campaigns-of-brand-campaign");
    expect(screen.queryByTestId("campaigns-of-social")).toBeNull();
    fireEvent.click(screen.getByTestId("only-brand-campaign"));
    await screen.findByTestId("campaigns-of-social");
    expect(screen.getByTestId("where").textContent).toBe("");
  });

  // the owner, 28 Nov: the social product is the same engine as the console with a different skin: the social menu is the console's menu, its campaigns where the console lists its objectives, no More fold,
  // no home-world objectives, Tools and Settings folded as in the console skin.
  it("the menu is the console skin's: Inbox, Chat, then his objectives in the objective row, Tools and Settings folded", async () => {
    at(<SidebarNav />);
    const pinned = await screen.findByTestId("sidebar-campaigns", undefined, { timeout: 8000 });
    const main = screen.getByTestId("nav-main");
    const entries = [...main.querySelectorAll("a")].map((a) => a.textContent?.replace(/\d+/g, "").trim());
    expect(entries.slice(0, 2)).toEqual(["Inbox", "Chat"]);
    expect(entries).not.toContain("Home"); // the name at the top opens Home, as in the console skin
    // the pinned campaigns in his order (1, 2, 3), each with its number ring; the unpinned one is not here
    //  (his ^e-483365 "every entry of the sidebar is identical in structure"): each is the console skin's own
    // objective row under one Objectives heading, named Product: goal, opening its objective page
    await waitFor(() => expect(within(pinned).getAllByTestId("sidebar-set").map((a) => a.dataset.set)).toEqual(["m-z1", "m-z2", "m-e1"]));
    expect(within(pinned).getAllByTestId("sidebar-set-wheel")).toHaveLength(3);
    expect(within(pinned).getByTestId("sidebar-goal-sets-all").textContent).toContain("Objectives");
    const first = within(pinned).getAllByTestId("sidebar-set-link")[0];
    expect(first.getAttribute("href")).toBe("/milestones/m-z1");
    expect(within(first).getByTestId("objective-product").textContent).toContain("Social");
    expect(within(first).getByTestId("objective-goal").textContent).toBe("Memory testers");
    expect(within(pinned).getByTestId("sidebar-add-campaign").textContent).toContain("Add objective");
    expect(within(pinned).getByTestId("sidebar-goal-sets-all").textContent).not.toMatch(/campaign/i);
    expect(main.compareDocumentPosition(pinned) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // the old social-only parts are gone: no More fold, no project groups, no home-world objectives, no other goals
    expect(screen.queryByTestId("sidebar-more-toggle")).toBeNull();
    expect(screen.queryByTestId("project-groups")).toBeNull();
    // one objective list: the social entries are drawn by the console skin's own list, once, never a second one
    expect(screen.getAllByTestId("sidebar-goal-sets")).toHaveLength(1);
    expect(pinned.contains(screen.getByTestId("sidebar-goal-sets"))).toBe(true);
    expect(screen.queryByTestId("sidebar-milestones")).toBeNull();
    // Tools after the campaigns, folded, with the social pages in it
    const tools = screen.getByTestId("nav-pages-toggle");
    expect(pinned.compareDocumentPosition(tools) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(tools);
    expect(within(screen.getByTestId("nav-pages-list")).getByText("Performance")).toBeTruthy();
    expect(screen.getByTestId("nav-settings-toggle")).toBeTruthy();
  });

  it("Home is the console skin's All objectives page with his pinned campaigns as the rows", async () => {
    at(<HomePage />);
    const home = await screen.findByTestId("campaigns-home");
    expect(within(home).getByRole("heading", { name: "Your objectives" })).toBeTruthy();
    await waitFor(() => expect(within(home).getAllByTestId("all-sets-row").map((r) => r.dataset.set)).toEqual(["m-z1", "m-z2", "m-e1"]));
    // lean rows: number ring, light, name, colour bar; the row opens the campaign
    const first = within(home).getAllByTestId("all-sets-row")[0];
    expect(within(first).getByTestId("campaign-ring")).toBeTruthy();
    expect(within(first).getByTestId("kr-strip")).toBeTruthy();
    expect(within(first).getByTestId("wheel-row-link").getAttribute("href")).toBe("/milestones/m-z1");
    expect(within(home).getByTestId("set-tab-inbox").getAttribute("href")).toBe("/inbox");
    expect(within(home).getByTestId("campaigns-home-more").textContent).toContain("1 more objective");
    // no old campaign grid
    expect(screen.queryByTestId("project-campaigns")).toBeNull();
  });

  it("the the console skin Home stays All objectives (no campaigns page)", async () => {
    vi.spyOn(api, "listScorecards").mockResolvedValue({ nodes: [{ id: "p1", kind: "pursuit", name: "Five testers", greens: 0, total: 0, spines: [], children: [], rows: [] }], spineInfo: {} } as never);
    at(<HomePage />, "/", SKINS.console);
    expect(await screen.findByTestId("goal-sets-page")).toBeTruthy();
    expect(screen.queryByTestId("campaigns-home")).toBeNull();
  });

  it("E907-S3: after the campaigns, SocialApp's own items, then Blocked, then the cards to review, and only then the history", async () => {
    vi.spyOn(api, "listCompanyWorlds").mockResolvedValue({
      worlds: [{ tenantId: "social-world", tenantName: "Sam", app: "SocialApp", appUrl: "https://cloud.example.com", items: [{ key: "ask:a", kind: "ask", id: "a", title: "Approve Sprint 1", openUrl: "https://cloud.example.com/" }] }],
    });
    at(<TeamPage />);
    const band = await screen.findByTestId("other-world");
    const campaigns = screen.getByTestId("project-campaigns");
    const blocked = await screen.findByText(/^Blocked on you/);
    const review = await screen.findByTestId("waiting-for-review");
    expect(campaigns.compareDocumentPosition(band) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(band.compareDocumentPosition(blocked) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(blocked.compareDocumentPosition(review) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // the history (Answered and the rest) comes after the review list, never between Blocked and it
    const answered = screen.queryAllByText(/^Answered/);
    for (const a of answered) expect(review.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("the the console skin home and menu keep their order", async () => {
    at(<SidebarNav />, "/", SKINS.console);
    const main = await screen.findByTestId("nav-main");
    // the console skin's name at the top opens Home (the goals view); the list starts with the Inbox.
    expect(screen.getByTestId("brand").getAttribute("href")).toBe("/");
    expect(screen.queryByTestId("nav-home")).toBeNull();
    expect([...main.querySelectorAll("a")][0].textContent).toContain("Inbox");
    expect(screen.queryByTestId("project-groups")).toBeNull();
    cleanup();
    at(<TeamPage />, "/", SKINS.console);
    expect(await screen.findByRole("heading", { name: "Inbox" })).toBeTruthy();
    expect(screen.queryByTestId("project-campaigns")).toBeNull();
  });
});
