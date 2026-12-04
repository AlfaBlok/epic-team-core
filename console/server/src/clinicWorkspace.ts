import fs from "node:fs";
import path from "node:path";
import type { Context, Hono } from "hono";
import { DEFAULT_TENANT, type DB } from "./db.js";
import { currentAuth } from "./auth/identity.js";
import { clinicIn, loadClinics, type Clinic } from "./clinicDemo.js";
import type { ClinicDe } from "./clinicForward.js";
import type { ChapterTab } from "./clinicChapters.js";

/**
 * The owner's words, 2 Dec 2026 ("let's make this demo live in the customer environment to begin
 * with"): a clinic's receptionist lives inside its own EpicTeam workspace.
 *
 *   EpicDesk Clinic workspace (cloud.epicteam.app, made by the same sign-up and checkout as any customer's)
 *        │  GET /api/tenants/<ws>/clinic            which clinic file names this workspace (docs/clinics/<slug>.json
 *        │                                           `workspace`), its receptionist, its chapters and the call link
 *        └─ GET /api/tenants/<ws>/clinic/chapters   that clinic's chapters page (Inbox, Agent, Customers, Calls, Training,
 *                                                    briefing), read from the clinic records' own server in Germany
 *
 * One clinic, one workspace: the link is the clinic's file in the repo (root L-45), nothing kept here. The records stay
 * on the clinic server (clinicServer.ts): this console only asks it on the signed-in member's behalf, as the clinic
 * forward does for the owner's own clinic views. A caller sees only its own workspace's clinic (rule 3 of
 * auth/routeScope.ts answers another world's id 404; the handler checks the session's workspace again).
 */

export interface WorkspaceClinicView {
  tenant: string;
  slug: string;
  clinic: string;
  city: string;
  receptionist: string;
  lang: "es" | "ca" | "en";
  madeUp: boolean;
  /** EpicDesk Clinic's own chapters (docs/totems/epic-desk-clinic.json, kind data): the tabs the workspace draws. */
  tabs: { id: string; label: string; holds?: string }[];
  /** the receptionist's call page for this clinic (the two-sided demo's private link when it has one). */
  callLink?: string;
  /** the chapters page inside this workspace. */
  chapters: string;
  /** the training call: the owner teaches the receptionist (objectives, how she introduces herself) on its private link. */
  setupLink?: string;
  /** the clinic's own Google calendars page (clinicCalendar.ts). */
  calendar: string;
  /** every wheel of this workspace when it runs more than one business : its own clinic first, then each
   * clinic file whose `wheelOf` names this workspace. Each wheel has its own agent, knowledge and chapters. */
  wheels?: { slug: string; clinic: string; receptionist: string }[];
}

export interface ClinicWorkspaceDeps {
  /** every clinic file (clinicsIn of the home repo's docs/clinics). */
  clinics: () => Map<string, Clinic>;
  /** EpicDesk Clinic's chapters (clinicChapters.ts clinicTabs of the home repo). */
  tabs: () => ChapterTab[];
  /** the chapters page here, when the clinic records are kept here (no clinic server set). */
  chaptersHere: (slug: string) => string;
  /** the call link here, when the clinic records are kept here. */
  callLinkHere: (c: Clinic) => string | undefined;
  /** the training call link here, when the clinic records are kept here. */
  setupLinkHere?: (c: Clinic) => string | undefined;
  /** the practice's decision on a receptionist's proposed learning, when the clinic records are kept here. */
  decideHere?: (id: string, b: { action: string; text?: string; by?: string; slug?: string }) => Promise<unknown>;
  /** a person's feedback on one call, when the clinic records are kept here. */
  feedbackHere?: (call: string, b: { text: string; voice?: boolean; by?: string; slug?: string }) => unknown;
  /** the clinic records' own server (clinicForward.ts); unset: they are kept here. */
  de?: ClinicDe;
  fetch?: typeof fetch;
  /** the clinic pages' public address (clinicPublicBase). */
  publicBase?: () => string;
}

/**
 * the workspace's wheels (the owner's words, 4 Dec 2026: "One account of Epic Desk, and then inside I have
 * 10 wheels ... each wheel is like an environment with different knowledge, a different number, and a different ElevenLabs
 * agent"): the clinic whose file names this workspace first, then every clinic whose `wheelOf` names it. A wheel keeps its
 * own workspace too, so nothing it had there moves.
 */
export function clinicsOfWorkspace(clinics: Map<string, Clinic>, tenant: string): Clinic[] {
  if (!tenant) return [];
  const all = [...clinics.values()];
  return [...all.filter((c) => c.workspace === tenant), ...all.filter((c) => c.workspace !== tenant && (c.wheelOf ?? []).includes(tenant))];
}

/** the clinic whose file names this workspace (or, with `wheel`, that wheel of it), or undefined. */
export function clinicOfWorkspace(clinics: Map<string, Clinic>, tenant: string, wheel?: string): Clinic | undefined {
  if (!tenant) return undefined;
  if (wheel) return clinicsOfWorkspace(clinics, tenant).find((c) => c.slug === wheel);
  for (const c of clinics.values()) if (c.workspace === tenant) return c;
  return undefined;
}

/** the workspace route of one wheel: its own clinic at /clinic, another wheel at /clinic/w/<slug>. */
export function wheelBase(tenant: string, cl: Clinic): string {
  const t = `/api/tenants/${encodeURIComponent(tenant)}/clinic`;
  return cl.workspace === tenant ? t : `${t}/w/${encodeURIComponent(cl.slug)}`;
}

/**
 * a clinic whose workspace is paid is on: the workspace's own subscription (the workspace checkout, one per workspace)
 * stands for the clinic's plan, as a clinic_plans row `ws_<workspace>` the clinic server reads like any other. Without
 * it a clinic signed up the normal way would pay twice (the workspace, then the clinic's own activation page).
 */
export function workspacePlanRows(db: DB, clinics: Map<string, Clinic>): Record<string, unknown>[] {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'team_subscriptions'").get()) return [];
  const out: Record<string, unknown>[] = [];
  for (const c of clinics.values()) {
    if (!c.workspace) continue;
    const s = db.prepare("SELECT status, livemode, customer, email, started_at, updated_at FROM team_subscriptions WHERE tenant_id = ? ORDER BY updated_at DESC, started_at DESC LIMIT 1").get(c.workspace) as
      | { status: string; livemode: number; customer: string | null; email: string | null; started_at: string; updated_at: string }
      | undefined;
    if (s) out.push({ subscription: `ws_${c.workspace}`, slug: c.slug, customer: s.customer, email: s.email, status: s.status, livemode: s.livemode, trial_end: null, started_at: s.started_at, updated_at: s.updated_at });
  }
  return out;
}

/**
 * A new EpicDesk Clinic workspace gets its receptionist at once. The workspace's sign-up (or New workspace of
 * the clinic line) writes the clinic file that names it, so GET /api/tenants/<ws>/clinic finds it, its set-up call link
 * works and the clinic server (which pulls docs/clinics) answers its calls. Minimal and in English: the owner teaches the
 * rest on the set-up call (objectives, greeting, roles). Its own checkout stays on Stripe test (`payTest`).
 */
export const WORKSPACE_CLINIC_CITY = "Barcelona";
const kebab = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/** a free slug for the clinic: from its name (or the owner's email when the name is only the line's), never one in `taken`. */
export function workspaceClinicSlug(o: { name: string; email?: string; tenant: string }, taken: (slug: string) => boolean): string {
  const generic = /^(epicdesk( clinic)?|.*'s epicdesk clinic|.*'s business)$/i.test(o.name.trim());
  const mail = (o.email ?? "").split("@")[0];
  let base = kebab(generic ? mail || o.name.replace(/'s (epicdesk clinic|business)$/i, "") : o.name).slice(0, 32).replace(/-+$/, "");
  if (base.length < 3) base = `clinic-${base}`.replace(/-+$/, "");
  if (!taken(base)) return base;
  // the tenant id's short tail keeps the same workspace's slug stable; then a counter
  const tail = (o.tenant.split("-").pop() ?? "").slice(0, 6);
  if (tail && !taken(`${base}-${tail}`)) return `${base}-${tail}`;
  for (let i = 2; i < 1000; i++) if (!taken(`${base}-${i}`)) return `${base}-${i}`;
  throw new Error("no free clinic slug");
}

/** the clinic file of a new clinic-line workspace (it passes clinicIn, the clinic loader's own check). */
export function workspaceClinic(o: { slug: string; name: string; tenant: string; owner?: string; city?: string }): Clinic {
  const name = o.name.replace(/\s+/g, " ").trim().slice(0, 120) || "My business";
  const open = ["09:00-18:00"];
  const c = {
    slug: o.slug,
    clinic: name.length >= 2 ? name : `${name} business`,
    payTest: true,
    city: (o.city ?? "").trim().slice(0, 80) || WORKSPACE_CLINIC_CITY,
    lang: "en" as const,
    kind: "a business",
    receptionist: "Clara",
    memory: "calls" as const,
    workspace: o.tenant,
    hours: { lunes: open, martes: open, "miércoles": open, jueves: open, viernes: open },
    services: [{ name: "Intro call", price: "the team gives the price once it knows what you need", minutes: 30 }],
    ...(o.owner && o.owner.trim().length >= 2 ? { owner: { name: o.owner.trim().slice(0, 80), role: "owner" } } : {}),
    followUpDays: 1,
    notes: [`${name} set up this receptionist on EpicDesk Clinic and teaches her on its set-up call: until then, say what you do not know and file a ticket.`],
  };
  return clinicIn.parse(c) as Clinic;
}

/**
 * writes the clinic file of a new clinic-line workspace through the clinics' repo writer (commit + push): once per
 * workspace (a file that already names it is kept as it is).
 */
export async function makeWorkspaceClinic(o: {
  dir: string | undefined;
  write: (slug: string, make: (cur: string | undefined) => string, msg: string) => Promise<{ state: string; detail?: string }>;
  tenant: string;
  name: string;
  email?: string;
  owner?: string;
  city?: string;
}): Promise<{ state: string; slug?: string; detail?: string }> {
  if (!o.dir) return { state: "failed", detail: "no clinics folder" };
  const have = clinicOfWorkspace(loadClinics(o.dir), o.tenant);
  if (have) return { state: "exists", slug: have.slug };
  const slug = workspaceClinicSlug({ name: o.name, email: o.email, tenant: o.tenant }, (s) => fs.existsSync(path.join(o.dir!, `${s}.json`)));
  const c = workspaceClinic({ slug, name: o.name, tenant: o.tenant, owner: o.owner, city: o.city });
  const w = await o.write(slug, (cur) => cur ?? `${JSON.stringify(c, null, 2)}\n`, `EpicDesk Clinic: ${slug}'s receptionist for workspace ${o.tenant} (via console)`);
  return { ...w, slug };
}

/** whether the request may read this workspace's clinic: a member of it, or the platform's own (home world) login. */
export function mayRead(tenant: string): boolean {
  const ctx = currentAuth();
  if (!ctx || ctx.mode === "off") return true; // auth off (a dev copy, tests): every route is open, as everywhere else
  const a = ctx.identity;
  if (a.kind === "none") return false;
  return a.tenant === tenant || (a.tenant === DEFAULT_TENANT && a.kind !== "token");
}

export function mountClinicWorkspace(api: Hono, d: ClinicWorkspaceDeps) {
  const f = d.fetch ?? fetch;
  const notHere = { error: { code: "not_found", message: "This workspace has no clinic." } };

  /** the two-sided demo's public link, asked of the clinic server (its key is made there). */
  const callLinkDe = async (slug: string): Promise<string | undefined> => {
    try {
      const r = await f(`${d.de!.staff}/api/clinic-demo/two-sided`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
      if (!r.ok) return undefined;
      const j = (await r.json()) as { demos?: { slug: string; publicLink?: string; link?: string }[] };
      const x = (j.demos ?? []).find((y) => y.slug === slug);
      return x?.publicLink ?? x?.link;
    } catch {
      return undefined;
    }
  };

  /** the training call's public link, asked of the clinic server (its key is made there). */
  const setupLinkDe = async (slug: string): Promise<string | undefined> => {
    try {
      const r = await f(`${d.de!.staff}/api/clinic-demo/setup`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
      if (!r.ok) return undefined;
      const j = (await r.json()) as { clinics?: { slug: string; publicSetup?: string; link?: string }[] };
      const x = (j.clinics ?? []).find((y) => y.slug === slug);
      return x?.publicSetup ?? x?.link;
    } catch {
      return undefined;
    }
  };
  /** a clinic with no two-sided demo answers on its own public page (the open route on the clinic pages' address). */
  const ownPage = (cl: Clinic) => `${d.publicBase?.() ?? ""}/api/public/clinic/${cl.slug}`;

  api.get("/tenants/:id/clinic", async (c) => {
    const tenant = c.req.param("id") ?? "";
    if (!mayRead(tenant)) return c.json(notHere, 404);
    const all = clinicsOfWorkspace(d.clinics(), tenant);
    const want = c.req.query("wheel");
    const cl = want ? all.find((x) => x.slug === want) : (clinicOfWorkspace(d.clinics(), tenant) ?? all[0]);
    // a workspace he may read with no clinic is an answer, not a missing page (the page asks on every
    // objective, and a 404 there read as a dead end to the card check); a stranger still gets the same 404 as before
    if (!cl) return c.json(null);
    const callLink = (d.de ? await callLinkDe(cl.slug) : d.callLinkHere(cl)) ?? ownPage(cl);
    const setupLink = d.de ? await setupLinkDe(cl.slug) : d.setupLinkHere?.(cl);
    const view: WorkspaceClinicView = {
      tenant,
      slug: cl.slug,
      clinic: cl.clinic,
      city: cl.city,
      receptionist: cl.receptionist ?? cl.ours?.name ?? "Your receptionist",
      lang: cl.lang ?? "es",
      madeUp: !!cl.madeUp,
      tabs: d.tabs().map((t) => ({ id: t.id, label: t.label, ...(t.holds ? { holds: t.holds } : {}) })),
      ...(callLink ? { callLink } : {}),
      chapters: `${wheelBase(tenant, cl)}/chapters`,
      ...(setupLink ? { setupLink } : {}),
      calendar: `/api/tenants/${encodeURIComponent(tenant)}/clinic/calendar`,
      ...(all.length > 1 ? { wheels: all.map((x) => ({ slug: x.slug, clinic: x.clinic, receptionist: x.receptionist ?? x.ours?.name ?? "Your receptionist" })) } : {}),
    };
    return c.json(view);
  });

  // the desk manager or owner decides on what the receptionist proposed to learn: the chapters page's form
  // posts here (learnings/<id>, relative to the page); the decision is the clinic server's, for this workspace's clinic only
  const learningRoute = async (c: Context) => {
    const tenant = c.req.param("id") ?? "";
    if (!mayRead(tenant)) return c.json(notHere, 404);
    const cl = clinicOfWorkspace(d.clinics(), tenant, c.req.param("wheel"));
    if (!cl) return c.json(notHere, 404);
    const form = !/json/.test(c.req.header("content-type") ?? "");
    const b = (form ? await c.req.parseBody().catch(() => ({})) : await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const a = currentAuth()?.identity;
    const by = a && a.kind === "session" ? a.name || a.email : "the practice";
    const body = { action: String(b.action ?? ""), ...(typeof b.text === "string" ? { text: b.text } : {}), by, slug: cl.slug };
    const lid = c.req.param("lid") ?? "";
    const back = () => c.redirect(`${wheelBase(tenant, cl)}/chapters#inbox`, 303);
    try {
      if (!d.de) {
        if (!d.decideHere) return c.json(notHere, 404);
        const p = await d.decideHere(lid, body);
        return form ? back() : c.json(p);
      }
      const r = await f(`${d.de.staff}/api/clinic-demo/chapters/learnings/${encodeURIComponent(lid)}`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return c.json(j, (r.status === 404 || r.status === 409 || r.status === 400 ? r.status : 502) as 400);
      return form ? back() : c.json(j);
    } catch (e) {
      const st = (e as { status?: number }).status;
      if (st) return c.json({ error: { code: (e as { code?: string }).code ?? "error", message: (e as Error).message } }, st as 400);
      console.error(`clinic workspace ${tenant} learning: ${(e as Error).message}`);
      return c.json({ error: { code: "clinic_host_unreachable", message: "The clinic service is not answering. Try again in a minute." } }, 503);
    }
  };

  api.post("/tenants/:id/clinic/learnings/:lid", learningRoute);
  api.post("/tenants/:id/clinic/w/:wheel/learnings/:lid", learningRoute);

  // a person's feedback on one of her calls (the inbox's Give feedback, relative to the page: feedback/<call>);
  // the clinic server records the event and wakes its learner, for this workspace's clinic only
  const feedbackRoute = async (c: Context) => {
    const tenant = c.req.param("id") ?? "";
    if (!mayRead(tenant)) return c.json(notHere, 404);
    const cl = clinicOfWorkspace(d.clinics(), tenant, c.req.param("wheel"));
    if (!cl) return c.json(notHere, 404);
    const form = !/json/.test(c.req.header("content-type") ?? "");
    const b = (form ? await c.req.parseBody().catch(() => ({})) : await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const a = currentAuth()?.identity;
    const by = a && a.kind === "session" ? a.name || a.email : "the practice";
    const body = { text: String(b.text ?? ""), voice: b.voice === true || b.voice === "1", by, slug: cl.slug };
    const call = c.req.param("call") ?? "";
    const back = () => c.redirect(`${wheelBase(tenant, cl)}/chapters#inbox`, 303);
    try {
      if (!d.de) {
        if (!d.feedbackHere) return c.json(notHere, 404);
        const p = await d.feedbackHere(call, body);
        return form ? back() : c.json(p);
      }
      const r = await f(`${d.de.staff}/api/clinic-demo/chapters/feedback/${encodeURIComponent(call)}`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return c.json(j, (r.status === 404 || r.status === 400 ? r.status : 502) as 400);
      return form ? back() : c.json(j);
    } catch (e) {
      const st = (e as { status?: number }).status;
      if (st) return c.json({ error: { code: (e as { code?: string }).code ?? "error", message: (e as Error).message } }, st as 400);
      console.error(`clinic workspace ${tenant} feedback: ${(e as Error).message}`);
      return c.json({ error: { code: "clinic_host_unreachable", message: "The clinic service is not answering. Try again in a minute." } }, 503);
    }
  };

  api.post("/tenants/:id/clinic/feedback/:call", feedbackRoute);
  api.post("/tenants/:id/clinic/w/:wheel/feedback/:call", feedbackRoute);

  const chaptersRoute = async (c: Context) => {
    const tenant = c.req.param("id") ?? "";
    if (!mayRead(tenant)) return c.json(notHere, 404);
    const cl = clinicOfWorkspace(d.clinics(), tenant, c.req.param("wheel"));
    if (!cl) return c.json(notHere, 404);
    c.header("referrer-policy", "no-referrer");
    c.header("cache-control", "no-store");
    if (!d.de) return c.html(d.chaptersHere(cl.slug));
    try {
      const r = await f(`${d.de.staff}/api/clinic-demo/chapters/${encodeURIComponent(cl.slug)}`, { headers: { accept: "text/html" }, signal: AbortSignal.timeout(20_000) });
      if (!r.ok) return c.json({ error: { code: "clinic_host_error", message: `The clinic service answered ${r.status}.` } }, 502);
      return c.html(await r.text());
    } catch (e) {
      console.error(`clinic workspace ${tenant}: ${(e as Error).message}`);
      return c.json({ error: { code: "clinic_host_unreachable", message: "The clinic service is not answering. Try again in a minute." } }, 503);
    }
  };
  api.get("/tenants/:id/clinic/chapters", chaptersRoute);
  api.get("/tenants/:id/clinic/w/:wheel/chapters", chaptersRoute);
}
