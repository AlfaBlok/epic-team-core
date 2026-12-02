import type { Hono } from "hono";
import { DEFAULT_TENANT } from "./db.js";
import { currentAuth } from "./auth/identity.js";
import type { Clinic } from "./clinicDemo.js";
import type { ClinicDe } from "./clinicForward.js";
import type { ChapterTab } from "./clinicChapters.js";

/**
 * The owner's words, 2 Dec 2026 ("let's make this demo live in the customer environment to begin
 * with"): a clinic's receptionist lives inside its own EpicTeam workspace.
 *
 *   Epic Clinic workspace (cloud.epicteam.app, made by the same sign-up and checkout as any customer's)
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
  /** Epic Clinic's own chapters (docs/totems/epic-clinic.json, kind data): the tabs the workspace draws. */
  tabs: { id: string; label: string; holds?: string }[];
  /** the receptionist's call page for this clinic (the two-sided demo's private link when it has one). */
  callLink?: string;
  /** the chapters page inside this workspace. */
  chapters: string;
}

export interface ClinicWorkspaceDeps {
  /** every clinic file (clinicsIn of the home repo's docs/clinics). */
  clinics: () => Map<string, Clinic>;
  /** Epic Clinic's chapters (clinicChapters.ts clinicTabs of the home repo). */
  tabs: () => ChapterTab[];
  /** the chapters page here, when the clinic records are kept here (no clinic server set). */
  chaptersHere: (slug: string) => string;
  /** the call link here, when the clinic records are kept here. */
  callLinkHere: (c: Clinic) => string | undefined;
  /** the clinic records' own server (clinicForward.ts); unset: they are kept here. */
  de?: ClinicDe;
  fetch?: typeof fetch;
}

/** the clinic whose file names this workspace, or undefined. */
export function clinicOfWorkspace(clinics: Map<string, Clinic>, tenant: string): Clinic | undefined {
  if (!tenant) return undefined;
  for (const c of clinics.values()) if (c.workspace === tenant) return c;
  return undefined;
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

  api.get("/tenants/:id/clinic", async (c) => {
    const tenant = c.req.param("id") ?? "";
    if (!mayRead(tenant)) return c.json(notHere, 404);
    const cl = clinicOfWorkspace(d.clinics(), tenant);
    if (!cl) return c.json(notHere, 404);
    const callLink = d.de ? await callLinkDe(cl.slug) : d.callLinkHere(cl);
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
      chapters: `/api/tenants/${encodeURIComponent(tenant)}/clinic/chapters`,
    };
    return c.json(view);
  });

  api.get("/tenants/:id/clinic/chapters", async (c) => {
    const tenant = c.req.param("id") ?? "";
    if (!mayRead(tenant)) return c.json(notHere, 404);
    const cl = clinicOfWorkspace(d.clinics(), tenant);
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
  });
}
