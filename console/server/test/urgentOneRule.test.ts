import { describe, expect, it } from "vitest";
import { cutUrgentLead, rowLabelledUrgent } from "../src/review/ready.js";
import { inProgressFrom, isUrgentTicket, urgentFromQueue } from "../src/review/urgentInWork.js";
import type { Ticket } from "../src/tickets/ticketIndex.js";
import type { QueueTicket } from "../src/tickets/ticketQueue.js";

/**
 * E948-S313 next round (the owner 9 Dec 11:11Z, vn_cc6048bd: "this is urgent. Why is it not on the urgent section, man? How
 * difficult is it to understand that when I ask for something urgent, whether it's in progress or finished, I want to see it in
 * urgent?"). His urgent request in another repo, titled "URGENT, today: …", sat in the queue as normal and showed under In progress.
 * One rule says urgent; a ticket is in exactly one of Urgent and In progress, whatever its repo.
 */
const NOW = Date.parse("2026-12-09T11:20:00Z");
const HD_TITLE = "URGENT, today: where he goes next from the city for a calm week of work with a good bed: compare, with live prices";
const q = (p: Partial<QueueTicket>): QueueTicket =>
  ({
    id: "errands/E907-S30",
    repo: "errands",
    code: "E907-S30",
    spine: "docs/spines/root.md",
    title: HD_TITLE,
    hisWords: "",
    urgency: "normal",
    state: "working",
    stateSince: "2026-12-09T10:53:00.000Z",
    owner: "run_fdb12cc2-a5f2-411c-9e97-7235d307a840 — started 2026-12-09 10:53Z seat12 (urgent, card within 30 min)",
    comments: [],
    updatedAt: "2026-12-09T10:53:00.000Z",
    dueAt: "2026-12-09T14:51:00.000Z",
    attempts: 0,
    filedAt: "2026-12-09T10:51:00.000Z",
    roundAt: "2026-12-09T10:51:00.000Z",
    requestIds: [],
    test: false,
    topic: "",
    rounds: 0,
    also: [],
    ...p,
  }) as QueueTicket;
const t = (p: Partial<Ticket>): Ticket =>
  ({
    repo: "errands",
    id: "E907-S30",
    world: "home",
    epic: "EPIC-907",
    spine: "docs/spines/root.md",
    title: HD_TITLE,
    state: "active",
    status: "active",
    owner: "run_fdb12cc2-a5f2-411c-9e97-7235d307a840",
    dispatched: null,
    lease_until: "2026-12-09T12:53Z",
    kr: null,
    his_words: null,
    made: "2026-12-09",
    last_moved: null,
    link: null,
    next: null,
    why: null,
    ...p,
  }) as Ticket;

describe("one rule for urgent, Urgent and In progress (E948-S313)", () => {
  it("reads every way the desk labels his urgent request, never a row about urgent cards", () => {
    for (const title of [HD_TITLE, "URGENT: a phone today", "URGENT, part of E907-S24: a phone", "URGENT One-off: Google Cloud contacts", "URGENT regression, his 4th time: on his phone", "Urgent, before his flight: each objective", "Urgent. Adeje"])
      expect(rowLabelledUrgent(title), title).toBe(true);
    for (const title of ["Urgent answer cards read empty and pile up: lead with the answer", "Urgent asks reach him within minutes", "a request the desk files as URGENT shows in Urgent"])
      expect(rowLabelledUrgent(title), title).toBe(false);
    expect(cutUrgentLead(HD_TITLE).title).toMatch(/^Where he goes next from the city/);
  });

  it("an urgent ticket from another repo in work is in Urgent and never in In progress, even before the queue says urgent", () => {
    const rows = [q({})];
    const open = [t({})];
    const tickets = new Map(open.map((x) => [`${x.repo}/${x.id}`, x]));
    expect(isUrgentTicket(rows[0], open[0])).toBe(true);
    const urgent = urgentFromQueue(rows, { now: NOW, tickets, world: "home" });
    expect(urgent.map((r) => `${r.repo}/${r.code}`)).toEqual(["errands/E907-S30"]);
    expect(urgent[0].stage).toBe("in work");
    expect(urgent[0].name).toMatch(/^Where he goes next from the city/);
    const inProgress = inProgressFrom(rows, open, { now: NOW, world: "home" });
    expect(inProgress.map((r) => r.code)).not.toContain("E907-S30");
  });

  it("a ticket the queue already marks urgent stays in Urgent whatever its title, and a normal one is in In progress only", () => {
    const rows = [q({ id: "errands/E907-S27", repo: "errands", code: "E907-S27", title: "Alternatives to the POCO", urgency: "urgent" }), q({ id: "notes/E907-S1", repo: "notes", code: "E907-S1", title: "One-off: a charger" })];
    const urgent = urgentFromQueue(rows, { now: NOW });
    const inProgress = inProgressFrom(rows, [], { now: NOW });
    expect(urgent.map((r) => r.code)).toEqual(["E907-S27"]);
    expect(inProgress.map((r) => r.code)).toEqual(["E907-S1"]);
  });
});
