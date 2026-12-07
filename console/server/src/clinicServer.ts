/**
 * Clinic records in the EU: the clinic pages and their records on a server of their own, in the EU.
 *
 * A lean server, not a second console: it mounts only the clinic modules (clinicDemo, clinicInvites, clinicLetters,
 * clinicIntake) on its own SQLite file, so every clinic call, transcript, customer, booking, follow-up, set-up and
 * intake record is written here and nowhere else. The main console keeps none of them:
 *  - public port (CLINIC_PUBLIC_PORT, 8790, loopback): the clinic pages and the calls they make. The box's Traefik
 *    reaches it through a reverse ssh forward to its loopback, so the peer is loopback and
 *    Cf-Connecting-Ip is trusted exactly as on production (clientAddress.ts);
 *  - staff port (CLINIC_STAFF_PORT, 8791, loopback): the signed-in views (/api/clinic-demo/*, /api/clinic-intake/*),
 *    reached only by the main console through the same forward after its own sign-in check (clinicForward.ts),
 *    plus /api/clinic-de/plans, where the main console hands over a clinic's plan (payments stay there: no patient data).
 * Keys are read at use from the first key source the hosted entry sets, never written to disk.
 * Env: CLINIC_DB, CLINIC_PUBLIC_PORT, CLINIC_STAFF_PORT, CONSOLE_CLINICS_DIR (docs/clinics of CLINIC_REPO),
 * CLINIC_REPO (the checkout lead rows and set-up objectives are written to), CLINIC_TASKS_DIR (follow-up task files,
 * kept here only), CONSOLE_STATIC_DIR (fonts).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { Hono } from "hono";
import type { DB } from "./db.js";
import { PHONE_READBACK_MS, clinicsIn, createClinicDemo, mountClinicDemo, sweepCallText } from "./clinicDemo.js";
import { useLearningsHome } from "./learnings.js";
import { createClinicIntake, mountClinicIntake } from "./clinicIntake.js";
import { createLetters, lettersIn, mountLetters } from "./clinicLetters.js";
import { createInvites, mountInvites } from "./clinicInvites.js";
import { createFollowUp, repoFileWriter } from "./clinicFollowUp.js";
import { createLeads } from "./clinicLeads.js";
import { ensureClinicPlans } from "./clinicPlan.js";
import { endedCalls } from "./clinicMeter.js";
import { calendarLive, mountCalendarHandover } from "./clinicCalendar.js";
import { mountApptInvites } from "./clinicAppointmentInvite.js";
import { phoneMissed } from "./clinicPhoneMissed.js";
import { cloudflareSender } from "./auth/emailAccess.js";
import { keyFile } from "./identity.js";
import { sudoReadOrWait } from "./secretCache.js";
import { keyOrWait } from "./voice/voice.js";
import { serveOn } from "./systemdSockets.js";
import { DIRECT_PATHS, LIB_FILE, STATIC_FILE, mountDirect, rewriteDirect } from "./clinicDirect.js";

/** where a clinic record lives: answered on both ports, so a check can ask the German host itself. */
export const CLINIC_HOST_NAME = "epic-clinic-de";
/** paths the staff port answers; everything else there is 404. */
export const STAFF_PATHS = /^\/api\/(clinic-demo|clinic-intake|clinic-de)(\/|$)/;
/** paths the public port answers (the shapes the box's Traefik sends here); everything else there is 404. */
export const PUBLIC_PATHS = /^\/api\/public\/(clinic\/[a-z0-9-]{2,41}(\/|$)|carta(\/|$))|^\/fonts\/inter-(400|600)\.woff2$|^\/api\/health$/;
/** the checkout stays on the main console with payments (hosted stripeClinic.ts): never answered here. */
const CHECKOUT = /^\/api\/public\/clinic\/[a-z0-9-]{2,41}\/(checkout|start)$/;

export function clinicDb(file: string): DB {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  // the only console table the clinic modules share: the ElevenLabs agent ids per clinic (copied over at the move).
  db.exec("CREATE TABLE IF NOT EXISTS voice_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  return db;
}

export interface ClinicServerOpts {
  db: DB;
  clinicsDir: () => string | undefined;
  repoDir?: () => string | undefined;
  /** where each clinic's follow-up task file is kept (a plain folder on this server, not a git checkout). */
  tasksDir?: () => string | undefined;
  key: () => Promise<string | undefined>;
  staticDir?: string;
  now?: () => number;
  /** tests fake the doors and the mail. */
  eleven?: Parameters<typeof createClinicDemo>[0]["eleven"];
  /** the clinic site's static files (fonts, favicon, images) for pages served on the clinic address (clinicDirect.ts). */
  staticSite?: () => string | undefined;
  /** the release's built voice library (dist/clinic-lib, scripts/build-clinic-lib.mjs). */
  libDir?: () => string | undefined;
  intakeEleven?: Parameters<typeof createClinicIntake>[0]["eleven"];
  send?: Parameters<typeof createInvites>[0]["send"];
}

/** the two apps (public, staff) over the clinic modules on one DB. */
export function createClinicServer(o: ClinicServerOpts) {
  const { db } = o;
  // each voice agent's Learnings chapter is read from this server's own checkout (its sparse set holds docs/learnings/agents)
  useLearningsHome(() => o.repoDir?.());
  ensureClinicPlans(db);
  const write = repoFileWriter();
  const writeClinic = (slug: string, make: (cur: string | undefined) => string, msg: string) => {
    const dir = o.clinicsDir();
    if (!dir) return Promise.resolve({ state: "failed", detail: "no clinics folder" });
    const repo = o.repoDir?.() ?? dir;
    return write(repo, path.relative(repo, path.join(dir, `${slug}.json`)), make, msg);
  };
  // a follow-up names a caller and what they need: its task file stays on this server (tasksDir, no git), never pushed.
  const followUp = createFollowUp({ db, dir: o.tasksDir ?? o.clinicsDir, repoDir: () => undefined, ...(o.now ? { now: o.now } : {}) });
  const leads = createLeads({ repoDir: () => o.repoDir?.() });
  // the clinic's own Google calendars: a one-hour token the main console hands over, held in memory only (clinicCalendar.ts)
  const calendar = calendarLive(o.now);
  const demo = createClinicDemo({
    db,
    calendar,
    followUp,
    leads,
    writeClinic,
    clinics: clinicsIn(o.clinicsDir),
    home: () => o.repoDir?.(),
    // an approved learning is one line in her Learnings chapter, committed and pushed from this server's checkout
    writeRepo: write,
    key: o.key,
    ...(o.eleven ? { eleven: o.eleven } : {}),
    ...(o.now ? { now: o.now } : {}),
  });
  const letters = createLetters({ db, demo, letters: lettersIn(() => { const d = o.clinicsDir(); return d ? path.join(d, "letters") : undefined; }) });
  const invites = createInvites({ db, send: o.send ?? cloudflareSender().send, ...(o.now ? { now: o.now } : {}) });
  const intake = createClinicIntake({ db, key: o.key, clinics: clinicsIn(o.clinicsDir), writeClinic, ...(o.intakeEleven ? { eleven: o.intakeEleven } : {}), ...(o.now ? { now: o.now } : {}) });

  const api = new Hono();
  mountClinicDemo(api, demo, { invites, letterOk: (code) => !!letters.find(code) });
  mountInvites(api, invites, (slug) => demo.list().find((x) => x.slug === slug));
  mountClinicIntake(api, intake);
  mountLetters(api, letters, demo);
  // the main console hands over a clinic's plan when payments change it (clinicForward.ts mirrorPlans): staff port only.
  api.post("/clinic-de/plans", async (c) => {
    const rows = (await c.req.json().catch(() => null)) as Record<string, unknown>[] | null;
    if (!Array.isArray(rows)) return c.json({ error: { code: "validation_error", message: "a list of plan rows" } }, 400);
    const cols = (db.prepare("PRAGMA table_info(clinic_plans)").all() as { name: string }[]).map((x) => x.name);
    let n = 0;
    for (const r of rows.slice(0, 500)) {
      const keys = Object.keys(r).filter((k) => cols.includes(k));
      if (!keys.includes("slug") || !keys.includes("subscription")) continue;
      try {
        db.prepare(`INSERT OR REPLACE INTO clinic_plans (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((k) => r[k] as any));
        n++;
      } catch (e) {
        console.error("clinic-de plans:", (e as Error).message);
      }
    }
    return c.json({ ok: true, n });
  });
  // the meter's read: ended calls with their times only (id, clinic, kind, start, end), never a word said;
  // the main console sends each billable call's minutes to Stripe (clinicMeter.ts). Staff port only.
  api.get("/clinic-de/minutes", (c) => {
    const since = c.req.query("since") ?? "";
    if (!Number.isFinite(Date.parse(since))) return c.json({ error: { code: "validation_error", message: "since: an ISO time" } }, 400);
    return c.json({ calls: endedCalls(db, new Date(Date.parse(since)).toISOString()) });
  });
  // where a record lives, for the checks: counts only, never a record.
  mountCalendarHandover(api, calendar);
  // the appointment invites: the main console's pump reads and marks them (staff), the calendar file is public
  mountApptInvites(api, demo.appt);
  api.get("/clinic-de/where", (c) => c.json({ host: CLINIC_HOST_NAME, counts: counts(db) }));
  // phone calls that never reached her (ElevenLabs' own list, the server's key): counts per clinic only, staff port.
  api.get("/clinic-de/phone-missed", async (c) => {
    try {
      return c.json(await phoneMissed({ db, key: o.key, days: Number(c.req.query("days") || 7), ...(o.now ? { now: o.now } : {}) }));
    } catch (e) {
      return c.json({ error: { code: "unavailable", message: (e as Error).message.slice(0, 120) } }, 503);
    }
  });

  const health = (c: any) => c.json({ ok: true, host: CLINIC_HOST_NAME });
  const fonts = (c: any) => {
    const f = o.staticDir ? path.join(o.staticDir, "fonts", path.basename(c.req.path)) : undefined;
    if (!f || !fs.existsSync(f)) return c.text("not found", 404);
    return c.body(fs.readFileSync(f), 200, { "content-type": "font/woff2", "cache-control": "public, max-age=31536000, immutable" });
  };
  const make = (allow: RegExp, deny?: RegExp, direct = false) => {
    const app = new Hono();
    app.use("*", async (c, next) => {
      const p = c.req.path;
      const ok = allow.test(p) || (direct && (DIRECT_PATHS.test(p) || STATIC_FILE.test(p) || LIB_FILE.test(p)));
      if (!ok || (deny && deny.test(p))) return c.json({ error: { code: "not_found", message: "Not here." } }, 404);
      await next();
      c.header("X-Clinic-Host", CLINIC_HOST_NAME);
    });
    // the clinic address (a tunnel straight to this server, clinicDirect.ts) answers here: its guards, CORS for pages
    // loaded from the public site, the landing redirect and the clinic site's static files.
    if (direct) mountDirect(app, { staticDir: () => o.staticSite?.(), libDir: () => o.libDir?.(), home: () => process.env.CLINIC_HOME_URL, ...(o.now ? { now: o.now } : {}) });
    app.get("/api/health", health);
    app.get("/fonts/:f", fonts);
    app.route("/api", api);
    return app;
  };
  // Legal clearance row 14: each call's text is deleted after its clinic's period (default 30 days).
  const sweep = () => sweepCallText(db, clinicsIn(o.clinicsDir)(), (o.now ?? Date.now)());
  const pub = make(PUBLIC_PATHS, CHECKOUT, true);
  const publicApp = { fetch: (req: Request, env?: unknown) => pub.fetch(rewriteDirect(req), env as any), request: (input: string, init?: RequestInit) => pub.fetch(rewriteDirect(new Request(new URL(input, "http://localhost").toString(), init))) };
  return { demo, sweep, public: publicApp, staff: make(STAFF_PATHS) };
}

/** how many records of each clinic table this DB holds (the move's check and /api/clinic-de/where). */
export function counts(db: DB): Record<string, number> {
  const out: Record<string, number> = {};
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'clinic\\_%' ESCAPE '\\' ORDER BY name").all() as { name: string }[];
  for (const t of tables) out[t.name] = (db.prepare(`SELECT COUNT(*) AS n FROM "${t.name}"`).get() as { n: number }).n;
  return out;
}

/** the unit's entry (the hosted layer's clinicMain.ts runs it after identity and key source are set). */
export function startClinicServer(env: NodeJS.ProcessEnv = process.env) {
  const dbFile = env.CLINIC_DB;
  if (!dbFile) throw new Error("CLINIC_DB is not set");
  const host = env.HOST || "127.0.0.1";
  const db = clinicDb(dbFile);
  const key = keyOrWait(async () => env.ELEVENLABS_API_KEY || (await sudoReadOrWait(keyFile("ELEVENLABS_API_KEY"))));
  const s = createClinicServer({
    db,
    clinicsDir: () => env.CONSOLE_CLINICS_DIR,
    repoDir: () => env.CLINIC_REPO,
    ...(env.CLINIC_TASKS_DIR ? { tasksDir: () => env.CLINIC_TASKS_DIR } : {}),
    key,
    ...(env.CONSOLE_STATIC_DIR ? { staticDir: env.CONSOLE_STATIC_DIR } : {}),
    ...(env.CLINIC_STATIC_SITE ? { staticSite: () => env.CLINIC_STATIC_SITE } : {}),
    // the release bundle runs from server/dist, where build-release.sh puts the voice library (dist/clinic-lib).
    libDir: () => env.CLINIC_LIB_DIR || fileURLToPath(new URL("./clinic-lib/", import.meta.url)),
  });
  const sweep = () => {
    try {
      const n = s.sweep();
      if (n) console.log(`epic clinic (Germany): call text deleted from ${n} call(s) past their clinic's period`);
      // every ended receptionist call judged against her protocol (the wheel's clinic_protocol spoke reads it)
      const j = s.demo.judgeCalls();
      if (j) console.log(`epic clinic (Germany): ${j} call(s) judged against her protocol`);
    } catch (e) {
      console.error("epic clinic (Germany): call text sweep:", (e as Error).message);
    }
  };
  sweep();
  setInterval(sweep, 3_600_000).unref();
  // a phone call (her server tools) has no page to send its text: read back from ElevenLabs once it is over
  setInterval(() => {
    void s.demo
      .readBackPhone()
      .then((n) => n && console.log(`epic clinic (Germany): ${n} phone call(s) closed with their text`))
      .catch((e) => console.error("epic clinic (Germany): phone read-back:", (e as Error).message));
  }, PHONE_READBACK_MS).unref();
  const none = new Map<string, number>();
  const pub = Number(env.CLINIC_PUBLIC_PORT || 8790);
  const staff = Number(env.CLINIC_STAFF_PORT || 8791);
  serveOn(none, "public", { fetch: s.public.fetch, hostname: host, port: pub }, () => console.log(`epic clinic (Germany): public on ${host}:${pub}, db ${dbFile}`));
  serveOn(none, "staff", { fetch: s.staff.fetch, hostname: host, port: staff }, () => console.log(`epic clinic (Germany): staff on ${host}:${staff}`));
  const stop = () => {
    try {
      db.close();
    } finally {
      process.exit(0);
    }
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
