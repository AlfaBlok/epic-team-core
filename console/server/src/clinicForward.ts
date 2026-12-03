/**
 * The main console's side of the clinic records in the EU (clinicServer.ts on a server of their own).
 *
 * With CONSOLE_CLINIC_DE_PUBLIC and CONSOLE_CLINIC_DE_STAFF set (loopback ends of a reverse ssh forward), this console
 * keeps no clinic record: every clinic route it still receives is handed on whole, before any clinic module
 * could write here.
 *  - public clinic routes (/api/public/clinic/*, /api/public/carta*) go to the public port, the visitor's forwarded
 *    headers kept so the per-visitor limits still see the visitor; the checkout and its live status stay here (payments, no patient data);
 *  - signed-in clinic views (/api/clinic-demo/*, /api/clinic-intake/*) go to the staff port, after this console's own
 *    sign-in and scope check ran (the forward is a route handler, so auth middleware has already passed it);
 *  - a trial's magic link opened (a 200 on its page) is still told to the CRM here;
 *  - clinic_plans (the payment record of a clinic's plan, no patient data) is mirrored there when it changes.
 * The answer carries X-Clinic-Host from the clinic host, so a check sees where a record was written.
 * Unset: nothing changes (the clinic modules answer here, as before the move: the rollback).
 */
import crypto from "node:crypto";
import type { Context, Hono, Next } from "hono";
import type { DB } from "./db.js";

export interface ClinicDe {
  public: string;
  staff: string;
}

export function clinicDeFromEnv(env: NodeJS.ProcessEnv = process.env): ClinicDe | undefined {
  const p = env.CONSOLE_CLINIC_DE_PUBLIC?.trim();
  const s = env.CONSOLE_CLINIC_DE_STAFF?.trim();
  return p && s ? { public: p.replace(/\/+$/, ""), staff: s.replace(/\/+$/, "") } : undefined;
}

const CHECKOUT = /^\/api\/public\/clinic\/[a-z0-9-]{2,41}\/(checkout|start|pay)$/; // the checkout, its link and its read-only live status
const TRIAL = /^\/api\/public\/clinic\/([a-z0-9-]{2,41})\/trial$/;
/** request headers handed on: what the clinic modules read (visitor address, language, body type), nothing of the session. */
const PASS = ["content-type", "accept", "accept-language", "user-agent", "cf-connecting-ip", "x-forwarded-for", "x-real-ip", "x-forwarded-proto", "x-forwarded-host", "referer", "origin"];
/** answer headers kept (hop-by-hop and length are the server's own to set). */
const DROP = new Set(["connection", "keep-alive", "transfer-encoding", "content-length", "content-encoding"]);

export interface ForwardOpts {
  fetch?: typeof fetch;
  /** a trial's magic link was opened there (its page answered 200). */
  onTrialOpen?: (slug: string, o: { test: boolean }) => void;
  timeoutMs?: number;
}

/** register the forwards on the console's /api app; call it before the clinic modules mount their routes. */
export function mountClinicForward(api: Hono, de: ClinicDe, o: ForwardOpts = {}) {
  const f = o.fetch ?? fetch;
  const hand = (base: string) => async (c: Context, next: Next) => {
    const url = new URL(c.req.url);
    const p = url.pathname.startsWith("/api/") ? url.pathname : `/api${url.pathname}`;
    if (CHECKOUT.test(p)) return next();
    const headers = new Headers();
    for (const h of PASS) {
      const v = c.req.header(h);
      if (v) headers.set(h, v);
    }
    const peer = (c.env as any)?.incoming?.socket?.remoteAddress as string | undefined;
    // a caller that reached this console directly (no proxy header): its own address goes along as the last hop
    if (peer && !headers.has("x-forwarded-for")) headers.set("x-forwarded-for", peer.replace(/^::ffff:/i, ""));
    const method = c.req.method;
    const body = method === "GET" || method === "HEAD" ? undefined : await c.req.arrayBuffer();
    let r: Response;
    try {
      r = await f(`${base}${p}${url.search}`, { method, headers, ...(body ? { body } : {}), redirect: "manual", signal: AbortSignal.timeout(o.timeoutMs ?? 30_000) });
    } catch (e) {
      console.error(`clinic-de: ${method} ${p}: ${(e as Error).message}`);
      return c.json({ error: { code: "clinic_host_unreachable", message: "The clinic service is not answering. Try again in a minute." } }, 503);
    }
    const out = new Headers();
    r.headers.forEach((v, k) => {
      if (!DROP.has(k.toLowerCase())) out.set(k, v);
    });
    const m = TRIAL.exec(p);
    if (m && method === "GET" && r.status === 200) {
      try {
        o.onTrialOpen?.(m[1]!, { test: url.searchParams.get("t") === "test" });
      } catch (e) {
        console.error("clinic-de trial open:", (e as Error).message);
      }
    }
    return new Response(method === "HEAD" ? null : await r.arrayBuffer(), { status: r.status, headers: out });
  };
  const pub = hand(de.public);
  const staff = hand(de.staff);
  api.all("/public/clinic/*", pub);
  api.all("/public/carta", pub);
  api.all("/public/carta/*", pub);
  api.all("/clinic-demo/*", staff);
  api.all("/clinic-intake/*", staff);
}

/** clinic_plans as rows (empty when the table is not there yet). */
function planRows(db: DB): Record<string, unknown>[] {
  const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'clinic_plans'").get();
  return has ? (db.prepare("SELECT * FROM clinic_plans ORDER BY slug").all() as Record<string, unknown>[]) : [];
}

/** hand clinic_plans over when it changed; returns a stop function. The payment webhook stays here. */
export function mirrorPlans(db: DB, de: ClinicDe, o: { fetch?: typeof fetch; everyMs?: number; extra?: () => Record<string, unknown>[] } = {}): () => void {
  const f = o.fetch ?? fetch;
  let sent = "";
  const tick = async () => {
    let extra: Record<string, unknown>[] = [];
    try {
      extra = o.extra?.() ?? [];
    } catch (e) {
      console.error(`clinic-de plans extra: ${(e as Error).message}`);
    }
    const rows = [...planRows(db), ...extra];
    const h = crypto.createHash("sha256").update(JSON.stringify(rows)).digest("hex");
    if (h === sent) return;
    try {
      const r = await f(`${de.staff}/api/clinic-de/plans`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(rows), signal: AbortSignal.timeout(15_000) });
      if (r.ok) sent = h;
      else console.error(`clinic-de plans: ${r.status}`);
    } catch (e) {
      console.error(`clinic-de plans: ${(e as Error).message}`);
    }
  };
  void tick();
  const t = setInterval(() => void tick(), o.everyMs ?? 60_000);
  t.unref?.();
  return () => clearInterval(t);
}
