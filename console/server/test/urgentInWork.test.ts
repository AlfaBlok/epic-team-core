import { describe, expect, it } from "vitest";
import type { Ticket } from "../src/tickets/ticketIndex.js";
import { stageOfTicket, urgentInWork, urgentName } from "../src/review/urgentInWork.js";

const t = (p: Partial<Ticket>): Ticket => ({
  repo: "notes",
  id: "E907-S3",
  world: "home",
  epic: null,
  spine: "docs/spines/root.md",
  title: "URGENT: three light laptops he can buy in town today (new or used): long battery",
  state: "active",
  status: "active",
  owner: "run_f1af4337-e3eb-4bd0-926e-3eb29b086456 — claimed 2026-12-07T19:04Z, lease until 2026-12-07T21:04Z",
  dispatched: 1,
  lease_until: "2026-12-07T21:04Z",
  kr: [],
  his_words: [],
  made: "2026-12-07T19:02Z",
  last_moved: "2026-12-07T19:04Z",
  link: null,
  next: null,
  why: null,
  ...p,
});
const NOW = Date.parse("2026-12-07T19:30:00Z");

describe("urgent requests in work (E948-S289)", () => {
  it("shows an urgent row the moment it is filed, with its worker and stage", () => {
    const rows = urgentInWork([t({ state: "ready", status: "ready", owner: "Ticket worker" })], { now: NOW, world: "home" });
    expect(rows).toEqual([expect.objectContaining({ code: "E907-S3", stage: "filed", stageText: "Filed, a worker starts it now" })]);
    expect(rows[0].name).toBe("Three light laptops he can buy in town today");
    const live = urgentInWork([t({})], { now: NOW, lastStep: () => ({ text: "prices read", at: "2026-12-07T19:10:00Z" }) });
    expect(live[0]).toEqual(expect.objectContaining({ stage: "in work", worker: "run_f1af4337-e3eb-4bd0-926e-3eb29b086456", lastStep: { text: "prices read", at: "2026-12-07T19:10:00Z" } }));
  });
  it("keeps a row in review until its own card replaces it (the web drops it then)", () => {
    expect(urgentInWork([t({ state: "review", status: "review" })], { now: NOW })[0].stage).toBe("checking");
  });
  it("leaves out rows not labelled urgent, closed, old or of another world", () => {
    const rows = urgentInWork(
      [
        t({ id: "A", title: "a phone list" }),
        t({ id: "B", state: "done", status: "done (approved)" }),
        t({ id: "C", made: "2026-11-28T14:18Z" }),
        t({ id: "D", world: "other" }),
      ],
      { now: NOW, world: "home" },
    );
    expect(rows).toEqual([]);
  });
  it("reads the stage from the row's status", () => {
    expect(stageOfTicket({ state: "blocked", status: "blocked", owner: "", lease_until: null })).toBe("stuck");
    expect(stageOfTicket({ state: "parked", status: "parked", owner: "", lease_until: null })).toBeUndefined();
  });
  it("names the ask without its label", () => {
    expect(urgentName("URGENT, today: a laptop in his hand today in town, the next best thing")).toBe("A laptop in his hand today in town, the next best thing");
  });
});

describe("an urgent request not in his inbox within 20 minutes says why (E948-S289, E948-S294: the queue's urgent total)", () => {
  it("is on time before 20 minutes and late after, with the reason", () => {
    const filed = t({ made: "2026-12-07T19:15Z" });
    expect(urgentInWork([filed], { now: NOW })[0].late).toBeUndefined();
    expect(urgentInWork([filed], { now: NOW })[0].dueAt).toBe("2026-12-07T19:35:00.000Z");
    const late = urgentInWork([t({ made: "2026-12-07T18:50Z" })], { now: NOW, lastStep: () => ({ text: "prices read", at: "2026-12-07T19:10:00Z" }) })[0];
    expect(late.late?.why).toBe("The worker is still on it and needs more time. Last step: prices read.");
    expect(late.spine).toBe("docs/spines/root.md");
    const said = urgentInWork([t({ made: "2026-12-07T18:50Z", next: "late: the shop pages answer slowly, the first three phones are checked." })], { now: NOW })[0];
    expect(said.late?.why).toBe("The worker is still on it and needs more time: the shop pages answer slowly, the first three phones are checked.");
    const checking = urgentInWork([t({ made: "2026-12-07T18:50Z", state: "review", status: "review" })], { now: NOW })[0];
    expect(checking.late?.why).toMatch(/quality check/);
    const waiting = urgentInWork([t({ made: "2026-12-07T18:50Z", state: "ready", status: "ready", owner: "Ticket worker" })], { now: NOW })[0];
    expect(waiting.late?.why).toMatch(/No worker has started it yet/);
  });
});

describe("a held or snoozed urgent row (E948-S289)", () => {
  it("says the card was held and why, and leaves out a row he snoozed", () => {
    const held = urgentInWork([t({ made: "2026-12-07T18:50Z", state: "review", status: "review" })], { now: NOW, held: () => ({ reason: "card needs rewriting", problems: ["the screenshot is not in the repo"] }) })[0];
    expect(held.late?.why).toBe("The result is made, but its card was held back before it reached you: the screenshot is not in the repo. It went back to the team to fix.");
    expect(urgentInWork([t({ state: "review", status: "review — snoozed until: 2027-01-06T00:27Z" })], { now: NOW })).toEqual([]);
    expect(urgentInWork([t({ state: "review", status: "review — snoozed until: 2026-12-01T00:27Z" })], { now: NOW })).toHaveLength(1);
  });
});
