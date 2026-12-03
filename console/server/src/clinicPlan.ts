import type { DB } from "./db.js";

/**
 * A clinic pays for EpicDesk Clinic (the owner: "que un usuario pueda pagar").
 *
 *   clinic set up (docs/clinics/<slug>.json) ──▶ GET /api/public/clinic/<slug>/activar ── one button ──▶ Stripe Checkout
 *        ▲                                                                                         │ 7 días gratis, luego 40 €/mes (150 min), 0,30 €/min extra
 *        └── its receptionist answers ◀── clinic_plans: trialing / active ◀── the webhook (hosted stripeTeam.ts) ◀──┘
 *
 * The plan is the owner's price sketch on the EpicDesk Clinic deck (its price slide, his yes 29 Nov: "Your yes sets
 * €150"; it was 149, the price Lucía said on the call): 150 euros a month a clinic, after 14 free days; now the
 * owner's per-minute price below. A real
 * clinic's receptionist answers only while its plan is on (trialing, active or past_due); our made-up demo clinics always
 * answer. The checkout and the webhook are the hosted billing plug's (the same Stripe account as the EpicTeam plan); this file
 * holds only the state they write and the page the clinic opens, so a one-team console shows the page with no button.
 */
// The owner's monthly plan (his yes 3 Dec: "40 euro for a month ... includes some basic minutes ... a price per minute.
// Super simple"): €40 a month with 150 minutes of call answered included, then €0.30 a minute, the first week free. The
// prepaid packs are no longer sold; anyone who bought one keeps it. The same
// numbers as PLAN in scripts/epic_desk_stripe.py, which makes the two Stripe prices; a test (e108s93ClinicLive) reads that
// file so the two cannot drift.
export const CLINIC_PLAN = {
  name: "EpicDesk",
  eurPerMonth: 40,
  includedMinutes: 150,
  eurPerMinute: 0.3,
  trialDays: 7,
} as const;
const eurEn = (v: number) => `€${v % 1 ? v.toFixed(2) : v.toLocaleString("en-IE")}`;
const eurEs = (v: number) => `${v % 1 ? v.toFixed(2).replace(".", ",") : v.toLocaleString("es-ES")} €`;
const ON = new Set(["trialing", "active", "past_due"]);

export interface ClinicPlan {
  slug: string;
  status: string;
  subscription: string;
  livemode: boolean;
  trialEnd?: string;
  startedAt: string;
  updatedAt: string;
}

export function ensureClinicPlans(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS clinic_plans (
      subscription TEXT PRIMARY KEY,
      slug TEXT NOT NULL,
      customer TEXT,
      email TEXT,
      status TEXT NOT NULL,
      livemode INTEGER NOT NULL DEFAULT 0,
      trial_end TEXT,
      started_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS clinic_plans_slug ON clinic_plans (slug, updated_at);
  `);
}

/** the clinic's newest plan, when it ever opened one. */
export function clinicPlan(db: DB, slug: string): ClinicPlan | undefined {
  ensureClinicPlans(db);
  const r = db.prepare("SELECT * FROM clinic_plans WHERE slug = ? ORDER BY updated_at DESC, started_at DESC LIMIT 1").get(slug) as Record<string, any> | undefined;
  if (!r) return undefined;
  return { slug: r.slug, status: r.status, subscription: r.subscription, livemode: !!r.livemode, ...(r.trial_end ? { trialEnd: r.trial_end } : {}), startedAt: r.started_at, updatedAt: r.updated_at };
}

export const planOn = (p: ClinicPlan | undefined) => !!p && ON.has(p.status);

/** a paid checkout: the clinic's plan starts (its trial first); the same subscription again only refreshes it. */
export function startClinicPlan(db: DB, o: { slug: string; subscription: string; customer?: string; email?: string; livemode: boolean; trialEnd?: string; at: string }) {
  ensureClinicPlans(db);
  const status = o.trialEnd && Date.parse(o.trialEnd) > Date.parse(o.at) ? "trialing" : "active";
  db.prepare(
    `INSERT INTO clinic_plans (subscription, slug, customer, email, status, livemode, trial_end, started_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(subscription) DO UPDATE SET status = excluded.status, trial_end = excluded.trial_end, updated_at = excluded.updated_at`,
  ).run(o.subscription, o.slug, o.customer ?? null, o.email || null, status, o.livemode ? 1 : 0, o.trialEnd ?? null, o.at, o.at);
  return status;
}

/** a subscription changed in Stripe: its status is kept; undefined = not a clinic plan. */
export function changeClinicPlan(db: DB, subscription: string, status: string, at: string): string | undefined {
  ensureClinicPlans(db);
  const r = db.prepare("SELECT slug FROM clinic_plans WHERE subscription = ?").get(subscription) as { slug: string } | undefined;
  if (!r) return undefined;
  db.prepare("UPDATE clinic_plans SET status = ?, updated_at = ? WHERE subscription = ?").run(status, at, subscription);
  return r.slug;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
const day = (iso: string | undefined, en = false) => {
  if (!iso) return "";
  const d = new Date(iso);
  return isNaN(+d) ? "" : d.toLocaleDateString(en ? "en-IE" : "es-ES", { day: "numeric", month: "long", year: "numeric", timeZone: en ? "Europe/Dublin" : "Europe/Madrid" });
};

/** the page's words, Spanish by default, English for a clinic whose receptionist speaks English (lang "en"). */
const T = (en: boolean, p = CLINIC_PLAN) =>
  en
    ? {
        lang: "en-IE",
        who: "Your receptionist",
        title: "Start your receptionist",
        onPunch: (who: string, clinic: string) => `${who} now answers ${clinic}'s calls.`,
        trialTill: (d: string) => ` Free trial until ${d}.`,
        offPunch: (clinic: string) => `Start ${clinic}'s receptionist: the first week free, then ${eurEn(p.eurPerMonth)} a month with ${p.includedMinutes} minutes included.`,
        steps: (who: string) => ["Set-up call", "Start with a card", `${p.trialDays} days free`, `${who} answers`],
        wait: "Payment received. Starting… this page refreshes by itself.",
        cancelled: "Nothing was charged. You can start whenever you like.",
        onTrial: (d: string) => `Free trial until ${d}; after that, ${eurEn(p.eurPerMonth)} a month with ${p.includedMinutes} minutes included, then ${eurEn(p.eurPerMinute)} a minute.`,
        onPlan: `Running: ${eurEn(p.eurPerMonth)} a month with ${p.includedMinutes} minutes included, then ${eurEn(p.eurPerMinute)} a minute.`,
        test: " Test mode: nothing real was charged.",
        on: "Started.",
        pay: `Start: ${p.trialDays} days free`,
        status: "Nothing is charged today. Cancel any time.",
        plan: "The plan",
        rows: [["Each month", eurEn(p.eurPerMonth)], ["Minutes of call included", String(p.includedMinutes)], ["Each extra minute", eurEn(p.eurPerMinute)], ["Trial on your own number", "the first week free"], ["Lock-in", "none"]],
        foot: "Payment is handled by Stripe. Patients keep ringing the number they know.",
        demo: " Demo clinic: test payments only.",
        opening: "Opening the secure payment…",
        unavailable: "Payment is not available right now.",
      }
    : {
        lang: "es",
        who: "Su recepcionista",
        title: "Activar recepcionista",
        onPunch: (who: string, clinic: string) => `${who} ya contesta las llamadas de ${clinic}.`,
        trialTill: (d: string) => ` Prueba gratis hasta el ${d}.`,
        offPunch: (clinic: string) => `Active la recepcionista de ${clinic}: la primera semana gratis, luego ${eurEs(p.eurPerMonth)} al mes con ${p.includedMinutes} minutos incluidos.`,
        steps: (who: string) => ["Puesta en marcha", "Activar con tarjeta", `${p.trialDays} días gratis`, `${who} contesta`],
        wait: "Pago recibido. Activando… esta página se actualiza sola.",
        cancelled: "No se ha cobrado nada. Puede activarla cuando quiera.",
        onTrial: (d: string) => `Prueba gratis hasta el ${d}; después, ${eurEs(p.eurPerMonth)} al mes con ${p.includedMinutes} minutos incluidos y ${eurEs(p.eurPerMinute)} cada minuto extra.`,
        onPlan: `En curso: ${eurEs(p.eurPerMonth)} al mes con ${p.includedMinutes} minutos incluidos y ${eurEs(p.eurPerMinute)} cada minuto extra.`,
        test: " Modo de prueba: no se ha cobrado nada real.",
        on: "Activada.",
        pay: `Activar: ${p.trialDays} días gratis`,
        status: "Hoy no se cobra nada. Se cancela cuando quiera.",
        plan: "El plan",
        rows: [["Cada mes", eurEs(p.eurPerMonth)], ["Minutos de llamada incluidos", String(p.includedMinutes)], ["Cada minuto extra", eurEs(p.eurPerMinute)], ["Prueba en su propio número", "la primera semana gratis"], ["Permanencia", "ninguna"]],
        foot: "El pago lo gestiona Stripe. Los pacientes siguen llamando al número de siempre.",
        demo: " Clínica de demostración: solo pagos de prueba.",
        opening: "Abriendo el pago seguro…",
        unavailable: "El pago no está disponible ahora.",
      };

/** the page a clinic opens after its set-up call: the plan, one button to Stripe, and whether its receptionist is on. */
/**
 * `pay`: the origin whose console takes payments (the public site). The Start button is a link to
 * `<pay>/api/public/clinic/<slug>/start` (stripeClinic.ts: the one checkout, then Stripe), so the page works the same on
 * the clinic address, which never takes payments, as on the public site; unset = its own address.
 */
export function activationPage(c: { slug: string; clinic: string; receptionist?: string; madeUp?: boolean; lang?: string }, plan: ClinicPlan | undefined, o: { back?: string; pay?: string } = {}): string {
  const on = planOn(plan);
  const en = c.lang === "en";
  const t = T(en);
  const who = c.receptionist ?? t.who;
  const punch = on
    ? `${t.onPunch(who, c.clinic)}${plan?.status === "trialing" && plan.trialEnd ? t.trialTill(day(plan.trialEnd, en)) : ""}`
    : t.offPunch(c.clinic);
  const steps = t.steps(who);
  const done = on ? 4 : 1;
  const note =
    o.back === "ok" && !on
      ? `<p id="wait" class="small">${esc(t.wait)}</p>`
      : o.back === "cancelled"
        ? `<p class="small">${esc(t.cancelled)}</p>`
        : o.back === "unavailable"
          ? `<p class="small">${esc(t.unavailable)}</p>`
          : "";
  return `<!doctype html>
<html lang="${t.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex"><title>${esc(t.title)} · ${esc(c.clinic)}</title>
<style>
@font-face{font-family:"Inter";font-weight:400;font-display:swap;src:url(/fonts/inter-400.woff2) format("woff2")}
@font-face{font-family:"Inter";font-weight:600;font-display:swap;src:url(/fonts/inter-600.woff2) format("woff2")}
:root{--paper:#f6f3ec;--ink:#1d1b17;--muted:#6b665c;--line:#d9d3c5;--green:#1f5c45;--card:#fffdf8}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.5 Inter,system-ui,sans-serif}
main{max-width:640px;margin:0 auto;padding:28px 16px 48px}
.tag{display:inline-block;font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:2px 10px}
h1{font-size:26px;line-height:1.2;margin:12px 0 8px;font-weight:600}
.punch{font-size:18px;margin:0 0 20px}
.flow{display:flex;align-items:center;gap:6px;margin:0 0 24px;flex-wrap:wrap}
.flow span{border:1px solid var(--line);border-radius:8px;padding:6px 10px;font-size:14px;background:var(--card);color:var(--muted)}
.flow span.done{border-color:var(--ink);color:var(--ink)}
.flow span.now{border-color:var(--green);color:var(--green);font-weight:600}
.flow i{font-style:normal;color:var(--muted)}
#pay{display:block;width:100%;padding:18px;border:0;border-radius:12px;background:var(--green);color:#fff;font:600 19px Inter,system-ui,sans-serif;cursor:pointer}
#pay[disabled]{opacity:.6;cursor:default}
#status{min-height:24px;margin:12px 0 0;color:var(--muted);font-size:15px}
.on{border:1px solid var(--green);border-radius:12px;padding:16px;background:var(--card)}
.on b{color:var(--green)}
section{margin-top:28px;border-top:1px solid var(--line);padding-top:16px}
h2{font-size:17px;margin:0 0 10px;font-weight:600}
table{width:100%;border-collapse:collapse;font-size:15px}
td{padding:6px 0;border-bottom:1px solid var(--line);vertical-align:top}
td:last-child{text-align:right;white-space:nowrap;padding-left:12px}
.small{font-size:13px;color:var(--muted)}
</style></head><body><main>
<span class="tag">${esc(CLINIC_PLAN.name)}</span>
<h1>${esc(c.clinic)}</h1>
<p class="punch" data-testid="plan-punch">${esc(punch)}</p>
<div class="flow" aria-hidden="true">${steps.map((s, i) => `<span class="${i < done ? "done" : ""}${i === (on ? 3 : 1) ? " now" : ""}">${esc(s)}</span>`).join("<i>→</i>")}</div>
${
  on
    ? `<div class="on" id="state" data-testid="plan-on"><b>${esc(t.on)}</b> ${esc(plan!.status === "trialing" ? t.onTrial(day(plan!.trialEnd, en)) : t.onPlan)}${plan!.livemode ? "" : esc(t.test)}</div>`
    : `<button id="pay" data-testid="plan-pay">${esc(t.pay)}</button>
<p id="status" role="status">${esc(t.status)}</p>${note}`
}
<section id="plan"><h2>${esc(t.plan)}</h2>
<table>
${t.rows.map(([a, b]) => `<tr><td>${esc(a)}</td><td>${esc(b)}</td></tr>`).join("\n")}
</table>
<p class="small">${esc(t.foot)}${c.madeUp ? esc(t.demo) : ""}</p></section>
</main>
${
  on
    ? ""
    : `<script type="module">
const start = ${JSON.stringify(`${(o.pay ?? "").replace(/\/+$/, "")}/api/public/clinic/${encodeURIComponent(c.slug)}/start`)};
const btn = document.getElementById("pay"), status = document.getElementById("status");
btn.onclick = () => { btn.disabled = true; status.textContent = ${JSON.stringify(t.opening)}; location.href = start; };
addEventListener("pageshow", (e) => { if (e.persisted) { btn.disabled = false; status.textContent = ${JSON.stringify(t.status)}; } });
if (document.getElementById("wait")) { let n = 0; try { n = Number(sessionStorage.getItem("clinicWait") || 0); sessionStorage.setItem("clinicWait", String(n + 1)); } catch {} if (n < 15) setTimeout(() => location.reload(), 4000); }
</script>`
}</body></html>`;
}
