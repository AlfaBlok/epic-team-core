import type { DB } from "./db.js";
import { CLINIC_CALL_MAX_S } from "./clinicDemo.js";
import { ensureClinicPlans } from "./clinicPlan.js";

/**
 * A clinic's call minutes reach the Stripe meter, so its plan bills them (€40 a month with 150 minutes
 * included, then €0.30 a minute: the metered price of CLINIC_PLAN reads the meter "EpicDesk call minutes").
 *
 *   clinic server (Germany): clinic_calls ──GET /api/clinic-de/minutes (times only, never a word)──▶ this pump (production)
 *        clinic_plans (customer, live or test) ──▶ one meter event a call, its identifier the call id ──▶ Stripe meter
 *
 * What is billed: an ended call of the clinic's own receptionist (not the set-up call, not the boss demo) that started
 * while its plan was on, at its length rounded up to the whole minute (a call is at most CLINIC_CALL_MAX_S). Calls
 * before the plan started are never billed. Each call is sent once: clinic_meter_events keeps every send, and Stripe
 * drops a repeated identifier too. The mode is the plan's own (a test plan's minutes go to Stripe's test meter).
 * Stripe takes events up to 35 days old, so the pump looks back 34 days at most.
 */
export const METER_EVENT = "epic_desk_call_minutes";
export const METER_LOOKBACK_MS = 34 * 86_400_000;
const NOT_BILLED = new Set(["setup", "boss"]);

export interface EndedCall {
  id: string;
  slug: string;
  kind: string;
  startedAt: string;
  endedAt: string;
}

/** ended calls since `since` (ISO), times only: what the meter needs and nothing of what was said. */
export function endedCalls(db: DB, since: string): EndedCall[] {
  const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'clinic_calls'").get();
  if (!has) return [];
  const rows = db
    .prepare("SELECT id, slug, COALESCE(kind, 'reception') kind, started_at s, ended_at e FROM clinic_calls WHERE ended_at IS NOT NULL AND started_at >= ? ORDER BY started_at LIMIT 5000")
    .all(since) as { id: string; slug: string; kind: string; s: string; e: string }[];
  return rows.map((r) => ({ id: r.id, slug: r.slug, kind: r.kind, startedAt: r.s, endedAt: r.e }));
}

/** a call's billed minutes: its length rounded up to the whole minute, at most the call cap; 0 = nothing to bill. */
export function callMinutes(c: Pick<EndedCall, "startedAt" | "endedAt">): number {
  const s = (Date.parse(c.endedAt) - Date.parse(c.startedAt)) / 1000;
  if (!Number.isFinite(s) || s < 1) return 0;
  return Math.ceil(Math.min(s, CLINIC_CALL_MAX_S) / 60);
}

export function ensureMeterTable(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS clinic_meter_events (
      call_id TEXT PRIMARY KEY,
      slug TEXT NOT NULL,
      customer TEXT NOT NULL,
      subscription TEXT NOT NULL,
      minutes INTEGER NOT NULL,
      livemode INTEGER NOT NULL,
      call_ended_at TEXT NOT NULL,
      state TEXT NOT NULL,
      detail TEXT,
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS clinic_meter_events_slug ON clinic_meter_events (slug, call_ended_at);
  `);
}

export interface MeterEvent {
  identifier: string;
  customer: string;
  minutes: number;
  /** unix seconds: when the call ended */
  timestamp: number;
  livemode: boolean;
  slug: string;
  subscription: string;
  endedAt: string;
}

interface PlanRow {
  subscription: string;
  slug: string;
  customer: string | null;
  status: string;
  livemode: number;
  started_at: string;
  updated_at: string;
}
const ON = new Set(["trialing", "active", "past_due"]);

/** the meter events still to send: each billable call of a clinic whose Stripe plan was on when the call started. */
export function pendingEvents(db: DB, calls: EndedCall[], nowMs: number): MeterEvent[] {
  ensureClinicPlans(db);
  ensureMeterTable(db);
  // a real Stripe plan has a customer and a sub_ id (a workspace's plan row, ws_<id>, is no Stripe subscription)
  const plans = (db.prepare("SELECT * FROM clinic_plans WHERE customer IS NOT NULL AND subscription LIKE 'sub\\_%' ESCAPE '\\' ORDER BY started_at").all() as PlanRow[]).filter((p) => ON.has(p.status));
  const sent = db.prepare("SELECT 1 FROM clinic_meter_events WHERE call_id = ? AND state = 'sent'");
  const oldest = nowMs - METER_LOOKBACK_MS;
  const out: MeterEvent[] = [];
  for (const c of calls) {
    if (NOT_BILLED.has(c.kind)) continue;
    const ended = Date.parse(c.endedAt);
    if (!Number.isFinite(ended) || ended < oldest || ended > nowMs) continue;
    const minutes = callMinutes(c);
    if (!minutes) continue;
    // the newest plan of the clinic that had started when the call did
    const plan = plans.filter((p) => p.slug === c.slug && Date.parse(p.started_at) <= Date.parse(c.startedAt)).pop();
    if (!plan?.customer) continue;
    if (sent.get(c.id)) continue;
    out.push({ identifier: c.id, customer: plan.customer, minutes, timestamp: Math.floor(ended / 1000), livemode: !!plan.livemode, slug: c.slug, subscription: plan.subscription, endedAt: c.endedAt });
  }
  return out;
}

export function recordEvent(db: DB, e: MeterEvent, state: "sent" | "failed", detail: string, at: string) {
  ensureMeterTable(db);
  db.prepare(
    `INSERT INTO clinic_meter_events (call_id, slug, customer, subscription, minutes, livemode, call_ended_at, state, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(call_id) DO UPDATE SET state = excluded.state, detail = excluded.detail, at = excluded.at`,
  ).run(e.identifier, e.slug, e.customer, e.subscription, e.minutes, e.livemode ? 1 : 0, e.endedAt, state, detail.slice(0, 300), at);
}

/** this month's metered minutes per clinic (UTC month), sent and failed: the check's numbers, never a record of a call. */
export function meterSummary(db: DB, nowMs: number) {
  ensureMeterTable(db);
  const d = new Date(nowMs);
  const from = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString();
  return db
    .prepare("SELECT slug, livemode, state, COUNT(*) calls, SUM(minutes) minutes, MAX(at) last FROM clinic_meter_events WHERE call_ended_at >= ? GROUP BY slug, livemode, state ORDER BY slug")
    .all(from) as { slug: string; livemode: number; state: string; calls: number; minutes: number; last: string }[];
}

export interface MeterPumpOpts {
  db: DB;
  /** the ended calls since an ISO time: this DB's own, or the clinic server's in Germany. */
  calls: (since: string) => Promise<EndedCall[]>;
  /** one meter event to Stripe (the hosted billing plug's); throws on a refusal. */
  send: (e: MeterEvent) => Promise<void>;
  now?: () => number;
  log?: (line: string) => void;
}

/** one pass: every pending call's minutes to the meter; the lines it logs. */
export async function meterOnce(o: MeterPumpOpts): Promise<{ sent: number; failed: number; minutes: number }> {
  const now = o.now ?? Date.now;
  const t = now();
  const calls = await o.calls(new Date(t - METER_LOOKBACK_MS - CLINIC_CALL_MAX_S * 1000).toISOString());
  const todo = pendingEvents(o.db, calls, t);
  let sent = 0;
  let failed = 0;
  let minutes = 0;
  for (const e of todo) {
    try {
      await o.send(e);
      recordEvent(o.db, e, "sent", "", new Date(now()).toISOString());
      sent++;
      minutes += e.minutes;
    } catch (err) {
      const m = String((err as Error).message ?? err);
      // Stripe already holds this identifier: the minutes are on the meter, so it counts as sent
      if (/duplicate|already (been )?(sent|exists|processed)/i.test(m)) {
        recordEvent(o.db, e, "sent", `already on the meter: ${m}`, new Date(now()).toISOString());
        sent++;
        continue;
      }
      recordEvent(o.db, e, "failed", m, new Date(now()).toISOString());
      failed++;
    }
  }
  if (sent || failed) o.log?.(`clinic meter: ${sent} call(s), ${minutes} minute(s) sent${failed ? `, ${failed} failed` : ""}`);
  return { sent, failed, minutes };
}

/** the pump, every `everyMs` (default 5 minutes); returns a stop function. */
export function startMeterPump(o: MeterPumpOpts & { everyMs?: number }): () => void {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await meterOnce(o);
    } catch (e) {
      console.error(`clinic meter: ${(e as Error).message}`);
    } finally {
      busy = false;
    }
  };
  void tick();
  const t = setInterval(() => void tick(), o.everyMs ?? 5 * 60_000);
  t.unref?.();
  return () => clearInterval(t);
}
