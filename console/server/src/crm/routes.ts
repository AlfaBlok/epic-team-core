import type { Context, Hono } from "hono";
import { credentialWorld, currentAuth } from "../auth/identity.js";
import { DEFAULT_TENANT } from "../db.js";
import { filedLine, type Crm } from "./crm.js";

/**
 * the CRM's API, each answer only the caller's own workspace (credentialWorld; the home world for the
 * console's own legacy callers). TENANT_SAFE (auth/routeScope.ts): nothing here takes a world from the request.
 *
 *   POST /api/crm/events          an agent's packet, as-is: { kind?, at?, summary?, agent?, campaign?, test?, ...what is known }
 *   POST /api/crm/links           a tracked link { url, known?, test? } -> { path: /l/<token> }; its click is an event
 *   POST /api/crm/classify        run the center's pass now (it also runs on every packet)
 *   GET  /api/crm/companies[?q=]  GET /api/crm/companies/:id (its people, leads and story)
 *   GET  /api/crm/people          GET /api/crm/events[?status=raw|unmatched|classified]  GET /api/crm/opportunities
 *   GET  /api/crm/analytics       the funnel per campaign: contacted, opened the link, had a conversation, meeting, paid
 *   GET  /api/crm/pipeline[?campaign=]   Pipedrive's board: one campaign's stages and its open deals
 *   POST /api/crm/deals           Pipedrive's "+ Deal": { company, person?, email?, phone?, value?, campaign? }: a deal at Loaded
 *
 * Record edits are staff only (his yes on the board with staff editing; his vn_9fe9b8c4 "we don't update any records"; a caller
 * changes no record): + Deal, move, won/lost, value and activities answer 403 staff_only to anything but a signed-in person
 * (a session login). An agent token, the gateway, legacy loopback trust and no identity at all are refused, in every auth mode.
 * An agent's packet (POST /api/crm/events, MCP file_event, a link click) only adds an inbox event (crm.ts classifyOne).
 *   GET  /api/crm/deals/:id       a deal: its company, people, activities and history
 *   POST /api/crm/deals/:id/move {stage}   POST /api/crm/deals/:id/status {status: won|lost|open, reason?}   POST /api/crm/deals/:id/value {value}
 *   GET  /api/crm/activities      POST /api/crm/activities {dealId, type, subject, dueAt?}   POST /api/crm/activities/:id/done {done?}
 *   GET  /l/<token>               open: files the click and sends the browser on (the address was stored when the link was made)
 */
const worldNow = () => credentialWorld() ?? DEFAULT_TENANT;
/** the signed-in person making a record edit, or undefined: only a session login is staff (never a token, legacy or none). */
export function staff(): string | undefined {
  const i = currentAuth()?.identity;
  return i?.kind === "session" ? i.name || i.email || "staff" : undefined;
}
const refused = (c: Context) =>
  c.json({ error: "staff_only", message: "only signed-in staff change a deal, company or person; agents only add events (POST /api/crm/events)" }, 403);
const testOf = (v: string | undefined) => (v === "real" || v === "test" ? v : "all");

export function mountCrm(api: Hono, crm: Crm): void {
  api.post("/crm/events", async (c) => {
    const body = await c.req.json().catch(() => undefined);
    try {
      const r = crm.file(worldNow(), body, "api");
      return c.json({ ...r, line: filedLine(r) }, 201);
    } catch (e) {
      return c.json({ error: "bad_packet", message: (e as Error).message }, 400);
    }
  });
  api.post("/crm/links", async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { url?: unknown; known?: unknown; test?: unknown };
    try {
      return c.json(crm.makeLink(worldNow(), b.url, b.known, b.test === true), 201);
    } catch (e) {
      return c.json({ error: "bad_link", message: (e as Error).message }, 400);
    }
  });
  api.post("/crm/classify", (c) => c.json(crm.sweep(worldNow())));
  api.get("/crm/companies", (c) => c.json({ companies: crm.companies(worldNow(), c.req.query("q") ?? "", testOf(c.req.query("test"))) }));
  api.get("/crm/companies/:id", (c) => {
    const r = crm.company(worldNow(), c.req.param("id"));
    return r ? c.json(r) : c.json({ error: "not_found" }, 404);
  });
  api.get("/crm/people", (c) => c.json({ people: crm.people(worldNow(), testOf(c.req.query("test"))) }));
  api.get("/crm/events", (c) => {
    const s = c.req.query("status");
    return c.json({ events: crm.events(worldNow(), { ...(s === "raw" || s === "unmatched" || s === "classified" ? { status: s } : {}), test: testOf(c.req.query("test")), limit: Number(c.req.query("limit")) || 200 }) });
  });
  api.get("/crm/opportunities", (c) => c.json({ opportunities: crm.opportunities(worldNow(), testOf(c.req.query("test"))) }));
  api.get("/crm/pipeline", (c) => c.json(crm.pipeline(worldNow(), { campaign: c.req.query("campaign"), test: testOf(c.req.query("test")) })));
  api.post("/crm/deals", async (c) => {
    const who = staff();
    if (!who) return refused(c);
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    try {
      return c.json({ deal: crm.addDeal(worldNow(), b, who) }, 201);
    } catch (e) {
      return c.json({ error: "bad_deal", message: (e as Error).message }, 400);
    }
  });
  api.get("/crm/deals/:id", (c) => {
    const r = crm.deal(worldNow(), c.req.param("id"));
    return r ? c.json(r) : c.json({ error: "not_found" }, 404);
  });
  const dealWrite = (path: string, run: (id: string, b: Record<string, unknown>, who: string) => unknown) =>
    api.post(path, async (c) => {
      const who = staff();
      if (!who) return refused(c);
      const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      try {
        const r = run(c.req.param("id")!, b, who);
        return r ? c.json({ deal: r }) : c.json({ error: "not_found" }, 404);
      } catch (e) {
        return c.json({ error: "bad_request", message: (e as Error).message }, 400);
      }
    });
  dealWrite("/crm/deals/:id/move", (id, b, who) => crm.move(worldNow(), id, b.stage, who));
  dealWrite("/crm/deals/:id/status", (id, b, who) => crm.setStatus(worldNow(), id, b.status, b.reason, who));
  dealWrite("/crm/deals/:id/value", (id, b, who) => crm.setValue(worldNow(), id, b.value, who));
  api.get("/crm/activities", (c) => c.json({ activities: crm.activities(worldNow(), testOf(c.req.query("test"))) }));
  api.post("/crm/activities", async (c) => {
    const who = staff();
    if (!who) return refused(c);
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    try {
      return c.json({ activity: crm.addActivity(worldNow(), { ...b, by: who }) }, 201);
    } catch (e) {
      return c.json({ error: "bad_activity", message: (e as Error).message }, 400);
    }
  });
  api.post("/crm/activities/:id/done", async (c) => {
    if (!staff()) return refused(c);
    const b = (await c.req.json().catch(() => ({}))) as { done?: unknown };
    const r = crm.doneActivity(worldNow(), c.req.param("id"), b.done !== false);
    return r ? c.json({ activity: r }) : c.json({ error: "not_found" }, 404);
  });
  api.get("/crm/analytics", (c) => c.json(crm.analytics(worldNow(), testOf(c.req.query("test")))));
}

/** the open click route, on the app (not under /api): a stranger's browser follows the link from an email. */
export function mountCrmClicks(app: Hono, crm: Crm): void {
  app.get("/l/:token", (c) => {
    let to: string | undefined;
    try {
      to = crm.click(c.req.param("token"), { user_agent: (c.req.header("user-agent") ?? "").slice(0, 200) });
    } catch {
      to = undefined;
    }
    return to ? c.redirect(to, 302) : c.text("This link is not valid.", 404);
  });
}
