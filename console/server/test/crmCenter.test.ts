import Database from "better-sqlite3";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createCrm, normalKind, readKnown } from "../src/crm/crm.js";
import { mountCrm, mountCrmClicks } from "../src/crm/routes.js";
import { runWithAuth } from "../src/auth/identity.js";
import { isTenantSafe } from "../src/auth/routeScope.js";
import { DEFAULT_TENANT } from "../src/db.js";

// (his call b35c73bd, 1 Dec): agents post a packet with only what is known; the center files it into the right
// company or person staff keep (it never makes or changes one); a click is an event; every workspace sees only its own. TEST data only.
function setup() {
  const db = new Database(":memory:");
  const crm = createCrm(db);
  const api = new Hono();
  mountCrm(api, crm);
  const app = new Hono();
  mountCrmClicks(app, crm);
  app.route("/api", api);
  return { db, crm, app };
}
const post = (app: Hono, path: string, body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("the center reads a packet in any words", () => {
  it("maps agents' words to the center's few kinds", () => {
    expect(normalKind("Email sent")).toBe("email_sent");
    expect(normalKind("incoming email")).toBe("email_reply");
    expect(normalKind("clicked")).toBe("link_click");
    expect(normalKind("phone call")).toBe("call");
    expect(normalKind("demo booked")).toBe("meeting");
    expect(normalKind("something new")).toBe("something_new");
    expect(normalKind(undefined)).toBe("event");
  });
  it("finds the email, the company domain (never a free mailbox) and the person", () => {
    const k = readKnown({ known: { from: "Ana Ruiz <ana@example.com>", role: "receptionist", clinic: "Lee Test Dental", city: "Cork" } });
    expect(k.emails).toEqual(["ana@example.com"]);
    expect(k.domain).toBe("example.com");
    expect(k.person).toBe("Ana Ruiz");
    expect(k.company).toBe("Lee Test Dental");
    expect(readKnown({ email: ["someone", "gmail.com"].join("@") }).domain).toBeUndefined();
  });
});

// his vn_9fe9b8c4 (1 Dec): "we just collect the message ... But we don't update any records. We literally only have an
// inbox of things that we organize by category". A packet adds one event and never makes, fills or moves a record.
/** a record staff keep (the tests write it straight in, as staff would). */
function staffRecords(db: Database.Database, world = "w1") {
  const t = "2026-12-01T09:00:00.000Z";
  db.prepare("INSERT INTO crm_companies (id, tenant_id, name, domain, phone, test, created_at, updated_at) VALUES ('co_staff', ?, 'Lee Test Dental', 'example.com', NULL, 1, ?, ?)").run(world, t, t);
  db.prepare("INSERT INTO crm_people (id, tenant_id, company_id, name, role, email, phone, test, created_at, updated_at) VALUES ('pe_staff', ?, 'co_staff', 'Ana Ruiz', NULL, 'ana@example.com', NULL, 1, ?, ?)").run(world, t, t);
  db.prepare("INSERT INTO crm_opportunities (id, tenant_id, company_id, person_id, campaign, stage, test, created_at, updated_at) VALUES ('op_staff', ?, 'co_staff', 'pe_staff', 'Test Clinic 1', 'contacted', 1, ?, ?)").run(world, t, t);
}
const records = (db: Database.Database) =>
  JSON.stringify(["crm_companies", "crm_people", "crm_opportunities"].map((t) => db.prepare(`SELECT * FROM ${t} ORDER BY id`).all()));

describe("an agent's packet only adds an inbox event", () => {
  it("a packet naming a new company and person makes no company, person or lead", () => {
    const { db, crm } = setup();
    const a = crm.file("w1", { kind: "email sent", campaign: "Test Clinic 1", test: true, known: { email: "ana@example.com", name: "Ana Ruiz", clinic: "Lee Test Dental", website: "https://example.com/", rating: 4.8, rating_count: 112 } }, "mcp");
    expect(a).toMatchObject({ status: "classified", kind: "email_sent" });
    expect(a.companyId).toBeUndefined();
    expect(a.personId).toBeUndefined();
    expect(a.note).toContain("inbox: email_sent");
    expect(a.note).toContain("no record made");
    expect(records(db)).toBe(JSON.stringify([[], [], []]));
    expect(crm.events("w1")).toHaveLength(1);
  });
  it("a caller claiming to be a known person changes nothing on her record or her lead", () => {
    const { db, crm } = setup();
    staffRecords(db);
    const before = records(db);
    // she is on file without a phone or role; the caller gives both, a new name, a reply and a booking
    const r = crm.file("w1", { kind: "reply", campaign: "Test Clinic 1", test: true, known: { from: "Mrs Doubtfire <ana@example.com>", phone: "+353 21 555 0101", role: "owner", clinic: "Another Name Dental", address: "1 Fake St", rating: 1 } }, "api");
    const m = crm.file("w1", { kind: "meeting booked", campaign: "Test Clinic 1", test: true, known: { email: "ana@example.com" } }, "mcp");
    expect(records(db)).toBe(before);
    // the events sit in the inbox, pointed at the records staff keep, and say the match was not checked
    expect(r).toMatchObject({ status: "classified", kind: "email_reply", companyId: "co_staff", personId: "pe_staff", opportunityId: "op_staff", stage: "contacted" });
    expect(m).toMatchObject({ kind: "meeting", stage: "contacted" });
    expect(r.note).toContain("not checked; no record changed");
    expect(crm.company("w1", "co_staff")!.events).toHaveLength(2);
  });
  it("a colleague at a known domain points at the company and makes no new person", () => {
    const { db, crm } = setup();
    staffRecords(db);
    const b = crm.file("w1", { kind: "call", test: true, known: { email: "dr.byrne@example.com", name: "Dr Byrne", role: "clinician" } }, "mcp");
    expect(b.companyId).toBe("co_staff");
    expect(b.personId).toBeUndefined();
    expect(crm.company("w1", "co_staff")!.people).toHaveLength(1);
  });
  it("an event from before the change, still unmatched, goes into the inbox on the next pass without making a record", () => {
    const { db, crm } = setup();
    db.prepare("INSERT INTO crm_events (id, tenant_id, at, filed_at, kind, source, packet, status, test) VALUES ('ev_old', 'w1', ?, ?, 'note', 'api', ?, 'unmatched', 1)").run(
      "2026-12-01T08:00:00.000Z",
      "2026-12-01T08:00:00.000Z",
      JSON.stringify({ known: { phone: "+353 21 555 0101", clinic: "Somewhere Dental" } }),
    );
    expect(crm.sweep("w1")).toEqual({ tried: 1, classified: 1 });
    expect(crm.events("w1")[0]).toMatchObject({ id: "ev_old", status: "classified" });
    expect(records(db)).toBe(JSON.stringify([[], [], []]));
  });
  it("each workspace sees only its own", () => {
    const { db, crm } = setup();
    staffRecords(db, "w1");
    const b = crm.file("w2", { kind: "email_sent", test: true, known: { email: "ana@example.com", clinic: "Lee Test Dental" } }, "api");
    expect(b.companyId).toBeUndefined();
    expect(crm.companies("w2")).toHaveLength(0);
    expect(crm.events("w1")).toHaveLength(0);
  });
});

describe("the API, a click and the analytics", () => {
  it("POST /api/crm/events takes a packet as-is; a tracked link's click is an event; the funnel counts each step", async () => {
    const { app, db } = setup();
    staffRecords(db, DEFAULT_TENANT);
    const filed = await post(app, "/api/crm/events", { kind: "email_sent", campaign: "Test Clinic 1", test: true, known: { email: "ana@example.com", clinic: "Lee Test Dental" } });
    expect(filed.status).toBe(201);
    const f = (await filed.json()) as { companyId: string; line: string };
    expect(f.line).toContain("classified");
    expect(f.companyId).toBe("co_staff");
    const link = (await (await post(app, "/api/crm/links", { url: "https://epicteam.app/clinics/lee/trial", test: true, known: { email: "ana@example.com", campaign: "Test Clinic 1" } })).json()) as { path: string };
    expect(link.path).toMatch(/^\/l\//);
    const go = await app.request(link.path);
    expect(go.status).toBe(302);
    expect(go.headers.get("location")).toBe("https://epicteam.app/clinics/lee/trial");
    expect((await app.request("/l/nottherealtoken")).status).toBe(404);
    const events = ((await (await app.request("/api/crm/events")).json()) as { events: { kind: string; source: string; company_id: string; status: string }[] }).events;
    const click = events.find((e) => e.kind === "link_click")!;
    expect(click).toMatchObject({ source: "click", company_id: f.companyId, status: "classified" });
    const a = (await (await app.request("/api/crm/analytics")).json()) as { funnel: { key: string; companies: number }[]; totals: { events: number } };
    expect(a.totals.events).toBe(2);
    expect(a.funnel.find((s) => s.key === "contacted")!.companies).toBe(1);
    // the funnel counts deals by the stage staff keep them at: the click is an event, it never moves the deal
    expect(a.funnel.find((s) => s.key === "engaged")!.companies).toBe(0);
    expect(a.funnel.find((s) => s.key === "conversation")!.companies).toBe(0);
    // a link only to https, and a bad packet answers 400
    expect((await post(app, "/api/crm/links", { url: "javascript:alert(1)" })).status).toBe(400);
    expect((await post(app, "/api/crm/events", [1, 2])).status).toBe(400);
  });
  it("a login of another workspace reads only its own tables", async () => {
    const { app, db } = setup();
    staffRecords(db, DEFAULT_TENANT);
    const other = { mode: "on" as const, identity: { kind: "session", userId: "u", tenant: "w9", email: "x@example.com" } as any };
    const r = await runWithAuth(other, () => app.request("/api/crm/companies"));
    expect(((await r.json()) as { companies: unknown[] }).companies).toHaveLength(0);
  });
  it("every CRM route is scoped (TENANT_SAFE)", () => {
    for (const [m, p] of [["GET", "/api/crm/companies"], ["GET", "/api/crm/companies/co_1"], ["GET", "/api/crm/analytics"], ["POST", "/api/crm/events"], ["POST", "/api/crm/links"], ["POST", "/api/crm/classify"]])
      expect(isTenantSafe(m, p)).toBe(true);
  });
});

// (his note e-f575d2: "It should look like Pipedrive ... It's just a pipeline"; his stages, note e-20cfc5): the lead
// is a Pipedrive deal on a board of stages with probabilities; won and lost are outcomes; activities plan the next step.
// (his yes on the board with only staff editing; vn_9fe9b8c4 "we don't update any records"; a caller changes no
// record): only a signed-in person makes or moves a deal; an agent's packet points at it and never moves it.
const STAFF = { mode: "on" as const, identity: { kind: "session", userId: "u1", tenant: DEFAULT_TENANT, email: "staff@example.com", name: "Test Staff", role: "member" } as any };
const AGENT = { mode: "on" as const, identity: { kind: "token", tokenId: "at_1", tenant: DEFAULT_TENANT, label: "voice agent" } as any };
const LEGACY = { mode: "on" as const, identity: { kind: "legacy", tenant: DEFAULT_TENANT, peer: "127.0.0.1" } as any };
const as = <T,>(who: typeof STAFF | typeof AGENT | typeof LEGACY, fn: () => T | Promise<T>): Promise<T> => Promise.resolve(runWithAuth(who, fn));

describe("Pipedrive's pipeline, staff only", () => {
  it("staff add a deal at Loaded 5%; the board shows his stages; an agent's packets point at it and never move it", () => {
    const { db, crm } = setup();
    const d = crm.addDeal("w1", { company: "Lee Test Dental", person: "Ana Ruiz", email: "ana@example.com", value: 150, campaign: "Test Clinic 1", test: true }, "Test Staff");
    expect(d).toMatchObject({ stage: "loaded", status: "open", value: 150 });
    const before = records(db);
    for (const kind of ["email_sent", "click", "asked for a call", "won", "lost"]) {
      const r = crm.file("w1", { kind, campaign: "Test Clinic 1", test: true, known: { email: "ana@example.com", clinic: "Lee Test Dental" } }, "mcp");
      expect(r).toMatchObject({ status: "classified", opportunityId: d.id, stage: "loaded" });
    }
    expect(records(db)).toBe(before);
    const board = crm.pipeline("w1");
    expect(board.stages.map((s) => s.probability)).toEqual([5, 10, 20, 30, 50, 70]);
    expect(board.deals).toHaveLength(1);
    expect(board.deals[0]).toMatchObject({ stage: "loaded", status: "open", company_name: "Lee Test Dental", person_name: "Ana Ruiz" });
    // a second deal with the same company reuses the company and person on file
    crm.addDeal("w1", { company: "Lee Test Dental", email: "ana@example.com", campaign: "Other", test: true }, "Test Staff");
    expect(crm.companies("w1")).toHaveLength(1);
    expect(crm.people("w1")).toHaveLength(1);
    expect(() => crm.addDeal("w1", { company: " " }, "Test Staff")).toThrow();
  });
  it("won and lost end a deal as an outcome, off the board; a drag moves it, both written into its history by name", () => {
    const { crm } = setup();
    const d = crm.addDeal("w1", { company: "Lee Test Dental", campaign: "C", test: true }, "Test Staff");
    crm.move("w1", d.id, "pilot", "Test Staff");
    expect(crm.pipeline("w1").deals[0].stage).toBe("pilot");
    expect(() => crm.move("w1", d.id, "won")).toThrow();
    crm.setStatus("w1", d.id, "lost", "no budget", "Test Staff");
    const b = crm.pipeline("w1");
    expect(b.deals).toHaveLength(0);
    expect(b.lost).toBe(1);
    // a later reply stays on the lost deal; it does not reopen it
    expect(crm.file("w1", { kind: "reply", campaign: "C", test: true, known: { clinic: "Lee Test Dental" } }, "api")).toMatchObject({ opportunityId: d.id, outcome: "lost" });
    const page = crm.deal("w1", d.id)!;
    expect(page.deal).toMatchObject({ status: "lost", lost_reason: "no budget", stage: "pilot" });
    expect(page.history.map((e) => e.kind)).toEqual(expect.arrayContaining(["loaded", "stage_changed", "lost", "email_reply"]));
    expect(page.history.find((e) => e.kind === "lost")!.agent).toBe("Test Staff");
    expect(crm.deal("w2", d.id)).toBeUndefined();
  });
  it("an activity plans the next step; the board shows the next one", () => {
    const { crm } = setup();
    const d = crm.addDeal("w1", { company: "Lee Test Dental", campaign: "C", test: true }, "Test Staff");
    const act = crm.addActivity("w1", { dealId: d.id, type: "call", subject: "Call Ana about the pilot", dueAt: "2026-12-03T10:00:00Z" });
    expect(crm.pipeline("w1").deals[0]).toMatchObject({ next_activity: "Call Ana about the pilot", open_activities: 1 });
    crm.doneActivity("w1", act.id);
    expect(crm.pipeline("w1").deals[0].open_activities).toBe(0);
    expect(() => crm.addActivity("w2", { dealId: d.id, subject: "x" })).toThrow();
  });
  it("over the API a signed-in person edits: + Deal, move, won, value, activities", async () => {
    const { app } = setup();
    const r = await as(STAFF, () => post(app, "/api/crm/deals", { company: "Harbour Test Dental", person: "Sam Lee", value: 150, campaign: "Test Clinic 1", test: true }));
    expect(r.status).toBe(201);
    const { deal } = (await r.json()) as { deal: { id: string } };
    expect((await as(STAFF, () => post(app, `/api/crm/deals/${deal.id}/move`, { stage: "conversation" }))).status).toBe(200);
    expect((await as(STAFF, () => post(app, `/api/crm/deals/${deal.id}/value`, { value: -1 }))).status).toBe(400);
    expect((await as(STAFF, () => post(app, `/api/crm/deals/${deal.id}/value`, { value: 300 }))).status).toBe(200);
    const act = await as(STAFF, () => post(app, "/api/crm/activities", { dealId: deal.id, type: "call", subject: "Call Sam" }));
    expect(act.status).toBe(201);
    const { activity } = (await act.json()) as { activity: { id: string; by: string } };
    expect(activity.by).toBe("Test Staff");
    expect((await as(STAFF, () => post(app, `/api/crm/activities/${activity.id}/done`, {}))).status).toBe(200);
    const board = (await (await as(STAFF, () => app.request("/api/crm/pipeline?campaign=Test%20Clinic%201"))).json()) as { deals: { stage: string; value: number }[] };
    expect(board.deals[0]).toMatchObject({ stage: "conversation", value: 300 });
    expect((await as(STAFF, () => post(app, `/api/crm/deals/${deal.id}/status`, { status: "won" }))).status).toBe(200);
  });
  it("an agent token, loopback trust or no identity can never edit: 403 and no record changes; its packet only adds an event", async () => {
    const { app, db, crm } = setup();
    staffRecords(db, DEFAULT_TENANT);
    const act = crm.addActivity(DEFAULT_TENANT, { dealId: "op_staff", subject: "Call Ana" });
    const before = records(db);
    const acts = () => JSON.stringify(db.prepare("SELECT * FROM crm_activities").all());
    const actsBefore = acts();
    const writes: [string, unknown][] = [
      ["/api/crm/deals", { company: "Mrs Doubtfire Test Dental", person: "Mrs Doubtfire" }],
      ["/api/crm/deals/op_staff/move", { stage: "pilot" }],
      ["/api/crm/deals/op_staff/status", { status: "won" }],
      ["/api/crm/deals/op_staff/value", { value: 9999 }],
      ["/api/crm/activities", { dealId: "op_staff", subject: "Mark it won" }],
      [`/api/crm/activities/${act.id}/done`, {}],
    ];
    for (const who of [AGENT, LEGACY]) {
      for (const [path, body] of writes) {
        const r = await as(who, () => post(app, path, body));
        expect(r.status, `${who.identity.kind} ${path}`).toBe(403);
        expect(((await r.json()) as { error: string }).error).toBe("staff_only");
      }
    }
    // no auth context at all (CONSOLE_AUTH off, a background call) is refused too
    for (const [path, body] of writes) expect((await post(app, path, body)).status).toBe(403);
    // the agent's own door stays open: its packet, even one saying the deal is won, only adds an inbox event
    const filed = await as(AGENT, () => post(app, "/api/crm/events", { kind: "won", summary: "Caller says they signed", known: { email: "ana@example.com", name: "Mrs Doubtfire" } }));
    expect(filed.status).toBe(201);
    expect(records(db)).toBe(before);
    expect(acts()).toBe(actsBefore);
    expect(crm.events(DEFAULT_TENANT)).toHaveLength(1);
  });
  it("every board route is scoped (TENANT_SAFE)", () => {
    for (const [m, p] of [["GET", "/api/crm/pipeline"], ["GET", "/api/crm/deals/op_1"], ["POST", "/api/crm/deals"], ["POST", "/api/crm/deals/op_1/move"], ["POST", "/api/crm/deals/op_1/status"], ["GET", "/api/crm/activities"], ["POST", "/api/crm/activities/ac_1/done"]])
      expect(isTenantSafe(m, p)).toBe(true);
  });
  it("the first leads that kept won as a stage become a won deal", () => {
    const db = new Database(":memory:");
    createCrm(db);
    db.prepare("INSERT INTO crm_opportunities (id, tenant_id, company_id, campaign, stage, test, created_at, updated_at) VALUES ('op_old', 'w1', 'co_x', '', 'won', 1, 't', 't')").run();
    const crm = createCrm(db);
    expect(crm.opportunities("w1")[0]).toMatchObject({ status: "won", stage: "meeting" });
  });
});
