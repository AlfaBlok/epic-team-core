import crypto from "node:crypto";
import type { DB } from "../db.js";

/**
 * the CRM behind Epic Leads (the owner's call b35c73bd, 1 Dec, q2). Four tables per workspace (tenant_id):
 *
 *   agent ──packet──▶ crm_events (raw, only what is known) ──the center──▶ the inbox, by category (records: staff only)
 *   (MCP file_event, POST /api/crm/events, a tracked link's click /l/<token>, a clinic's trial page opened)
 *
 * His words: "they just say, 'File this activity,' and then we make sure that this activity lands in the right place.
 * Like, we don't give that job to the agent"; "maybe he doesn't know what the company is ... He just says, 'This event
 * happened, and this is the information known'"; "the intelligence will be concentrated in the center". So an agent
 * never names an id or a status: the packet is stored as given, and `classify` (this file, the one place that knows the
 * corner cases) reads what it knows and files the event in the inbox under its category. Since his vn_9fe9b8c4 (1 Dec, "we
 * don't update any records"), it only points the event at a company or person staff already keep; it never makes, fills or
 * moves a company, a person or a lead from a packet. Only staff change a record. Nothing here contacts anyone.
 *
 *   crm_companies     a company or customer, with all we know of it (address, website, rating, rating count, team size)
 *   crm_people        a person, with their own contact details and the company id they belong to
 *   crm_events        the log: every thing that happened, raw packet kept whole, then the ids the center found
 *   crm_opportunities the leads: one per company and campaign; events point at it, only staff move it
 */

export type EventStatus = "raw" | "classified" | "unmatched";
/**
 * (his note e-f575d2, 1 Dec: "It should look like Pipedrive ... that's our CRM UX and kind of process flow. It's just
 * a pipeline"): the lead is a Pipedrive deal. Its pipeline has stages, each with a win probability, and its end is an outcome
 * (won or lost), never a stage. The stages and their probabilities are his own (note e-20cfc5): "loaded in the pipeline at
 * 5% ... the email has gone out, it's 10%. If they click on the link, it's at 20% ... more than one minute, it's like 30%. If
 * they ask for a call ... 50%"; then the free one-month pilot of note e-f575d2 (70% is ours: he named no number).
 */
export type Stage = "loaded" | "contacted" | "engaged" | "conversation" | "meeting" | "pilot";
export type Outcome = "won" | "lost";
export type DealStatus = "open" | Outcome;
export const PIPELINE: { key: Stage; label: string; probability: number }[] = [
  { key: "loaded", label: "Loaded", probability: 5 },
  { key: "contacted", label: "Email sent", probability: 10 },
  { key: "engaged", label: "Clicked", probability: 20 },
  { key: "conversation", label: "Talked", probability: 30 },
  { key: "meeting", label: "Call asked", probability: 50 },
  { key: "pilot", label: "Pilot", probability: 70 },
];
export const STAGES: Stage[] = PIPELINE.map((s) => s.key);
export const isStage = (v: unknown): v is Stage => typeof v === "string" && (STAGES as string[]).includes(v);
export type EventSource = "mcp" | "api" | "click" | "page" | "console";
export const ACTIVITY_TYPES = ["call", "email", "meeting", "task"] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number];

export function ensureCrmTables(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS crm_companies (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      name TEXT,
      domain TEXT,
      website TEXT,
      slug TEXT,
      address TEXT,
      city TEXT,
      phone TEXT,
      rating REAL,
      rating_count INTEGER,
      team_size TEXT,
      facts TEXT NOT NULL DEFAULT '{}',
      contacted_at TEXT,
      test INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS crm_companies_t ON crm_companies (tenant_id, domain);
    CREATE TABLE IF NOT EXISTS crm_people (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      company_id TEXT,
      name TEXT,
      role TEXT,
      email TEXT,
      phone TEXT,
      test INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS crm_people_t ON crm_people (tenant_id, email);
    CREATE TABLE IF NOT EXISTS crm_events (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      at TEXT NOT NULL,
      filed_at TEXT NOT NULL,
      kind TEXT NOT NULL,
      summary TEXT,
      agent TEXT,
      campaign TEXT,
      source TEXT NOT NULL,
      packet TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'raw',
      company_id TEXT,
      person_id TEXT,
      opportunity_id TEXT,
      classified_at TEXT,
      note TEXT,
      test INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS crm_events_t ON crm_events (tenant_id, at);
    CREATE INDEX IF NOT EXISTS crm_events_s ON crm_events (tenant_id, status);
    CREATE TABLE IF NOT EXISTS crm_opportunities (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      company_id TEXT NOT NULL,
      person_id TEXT,
      campaign TEXT NOT NULL DEFAULT '',
      stage TEXT NOT NULL,
      test INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_event_at TEXT
    );
    CREATE INDEX IF NOT EXISTS crm_opps_t ON crm_opportunities (tenant_id, company_id);
    -- a tracked link: the agent sends /l/<token>, the click is filed as an event with what the link knew
    CREATE TABLE IF NOT EXISTS crm_links (
      token TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      url TEXT NOT NULL,
      known TEXT NOT NULL DEFAULT '{}',
      test INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    -- Pipedrive's activities: the next step planned on a deal (a call, an email, a meeting, a task), with its due time
    CREATE TABLE IF NOT EXISTS crm_activities (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      deal_id TEXT,
      company_id TEXT,
      person_id TEXT,
      type TEXT NOT NULL,
      subject TEXT NOT NULL,
      due_at TEXT,
      done_at TEXT,
      note TEXT,
      by TEXT,
      test INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS crm_acts_t ON crm_activities (tenant_id, deal_id);
  `);
  // a lead is a Pipedrive deal: open, won or lost (an outcome, never a stage), a value, when it entered its stage
  const cols = new Set((db.prepare("PRAGMA table_info(crm_opportunities)").all() as { name: string }[]).map((c) => c.name));
  for (const [col, def] of [
    ["status", "TEXT NOT NULL DEFAULT 'open'"],
    ["value", "REAL"],
    ["currency", "TEXT NOT NULL DEFAULT 'EUR'"],
    ["title", "TEXT"],
    ["stage_at", "TEXT"],
    ["closed_at", "TEXT"],
    ["lost_reason", "TEXT"],
  ] as const)
    if (!cols.has(col)) db.exec(`ALTER TABLE crm_opportunities ADD COLUMN ${col} ${def}`);
  // the first leads kept won and lost as a stage: an outcome now, at the last stage before it
  db.exec(`UPDATE crm_opportunities SET status = stage, closed_at = COALESCE(closed_at, updated_at), stage = 'meeting' WHERE stage IN ('won', 'lost')`);
  db.exec(`UPDATE crm_opportunities SET stage_at = COALESCE(last_event_at, created_at) WHERE stage_at IS NULL`);
}

const newId = (p: string) => `${p}_${crypto.randomBytes(6).toString("hex")}`;
const clip = (v: unknown, n = 300) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : typeof v === "number" ? String(v) : undefined);

// ---------------------------------------------------------------- reading a packet (the center's corner cases)

/** free mailboxes: an address there names a person, never their company. */
const FREE_MAIL = new Set(["gmail.com", "googlemail.com", "hotmail.com", "outlook.com", "live.com", "yahoo.com", "yahoo.es", "icloud.com", "me.com", "aol.com", "eircom.net", "protonmail.com", "proton.me", "gmx.com", "msn.com"]);
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

/** the kinds agents write, in any words, mapped to the center's few (an unknown kind is kept as written). */
const KIND_WORDS: [RegExp, string][] = [
  [/^((lead|deal|company)[ _-]?)?(loaded|added|imported|sourced|shortlisted)$|^(lead|deal)[ _-]?(created|new)$|^new[ _-]?(lead|deal)$/, "loaded"],
  [/^(call|meeting|demo)[ _-]?(asked|requested|request)$|^asked[ _-]?for[ _-]?(a[ _-]?)?(call|meeting|demo)$/, "call_requested"],
  [/^pilot([ _-]?(started|start|agreed|begun))?$/, "pilot"],
  [/^(email|mail)[ _-]?(sent|out|outbound)$|^sent[ _-]?(email|mail)$|^outreach$/, "email_sent"],
  [/^(letter|post)[ _-]?(sent|posted)$/, "letter_sent"],
  [/^(email|mail)[ _-]?(in|inbound|incoming|reply|received)$|^(reply|replied|incoming[ _-]?email)$/, "email_reply"],
  [/^(email|mail)[ _-]?open(ed)?$/, "email_open"],
  [/^(link[ _-]?)?click(ed)?$|^link[ _-]?(click|clicked|opened)$/, "link_click"],
  [/^(page|trial)[ _-]?(open|opened|view|visit)$/, "page_open"],
  [/^(call|phone[ _-]?call|call[ _-]?(in|inbound|out|outbound|ended|took[ _-]?place))$/, "call"],
  [/^(meeting|meeting[ _-]?(booked|set)|demo[ _-]?booked)$/, "meeting"],
  [/^(paid|payment|won|signed)$/, "won"],
  [/^(lost|declined|unsubscribe(d)?|not[ _-]?interested|opt[ _-]?out)$/, "lost"],
];
export function normalKind(raw: unknown): string {
  const k = String(raw ?? "").trim().toLowerCase().replace(/\s+/g, "_").slice(0, 60);
  if (!k) return "event";
  for (const [re, to] of KIND_WORDS) if (re.test(k)) return to;
  return k;
}

/** how far each kind moves a deal (only forward: "the pipeline moves by itself because I'm just tracking him"). */
const KIND_STAGE: Record<string, Stage> = {
  loaded: "loaded",
  email_sent: "contacted",
  letter_sent: "contacted",
  email_open: "engaged",
  link_click: "engaged",
  page_open: "engaged",
  email_reply: "conversation",
  call: "conversation",
  call_requested: "meeting",
  meeting: "meeting",
  pilot: "pilot",
};
export const stageOf = (kind: string): Stage | undefined => KIND_STAGE[kind];
/** the kinds that end a deal: an outcome, as in Pipedrive's Won and Lost buttons. */
const KIND_OUTCOME: Record<string, Outcome> = { won: "won", lost: "lost" };
export const outcomeOf = (kind: string): Outcome | undefined => KIND_OUTCOME[kind];
export const stageLabel = (s: string) => PIPELINE.find((x) => x.key === s)?.label ?? s;

export interface Known {
  emails: string[];
  phones: string[];
  domain?: string;
  website?: string;
  company?: string;
  slug?: string;
  person?: string;
  role?: string;
  address?: string;
  city?: string;
  rating?: number;
  ratingCount?: number;
  teamSize?: string;
  value?: number;
  seconds?: number;
}

const domainOf = (v: string): string | undefined => {
  try {
    const u = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
    const h = u.hostname.toLowerCase().replace(/^www\./, "");
    return /\.[a-z]{2,}$/.test(h) ? h : undefined;
  } catch {
    return undefined;
  }
};
const digits = (v: string) => v.replace(/[^\d+]/g, "").replace(/^00/, "+");

/** every value of the packet, flattened (keys lower case, nested objects joined by a dot). */
function flat(o: unknown, pre = "", out: [string, unknown][] = [], depth = 0): [string, unknown][] {
  if (depth > 4 || !o || typeof o !== "object") return out;
  for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
    const key = (pre ? `${pre}.${k}` : k).toLowerCase();
    if (v && typeof v === "object" && !Array.isArray(v)) flat(v, key, out, depth + 1);
    else if (Array.isArray(v)) v.slice(0, 20).forEach((x) => (x && typeof x === "object" ? flat(x, key, out, depth + 1) : out.push([key, x])));
    else out.push([key, v]);
  }
  return out;
}
const leaf = (k: string) => k.split(".").pop()!;
const firstOf = (pairs: [string, unknown][], keys: RegExp) => {
  for (const [k, v] of pairs) if (keys.test(leaf(k)) && clip(v)) return clip(v)!;
  return undefined;
};

/** what the packet knows, whatever words the agent used. */
export function readKnown(packet: unknown): Known {
  const pairs = flat(packet);
  const emails = new Set<string>();
  const phones = new Set<string>();
  let fromName: string | undefined;
  for (const [k, v] of pairs) {
    if (typeof v !== "string") continue;
    // an email in a field about the person (from, email, to, contact), never in free text like the summary or a body
    if (/^(from|email|e_mail|mail|to|reply_to|contact|address|sender|person_email|contact_email)$/.test(leaf(k)) || /email/.test(leaf(k))) {
      const m = v.match(new RegExp(EMAIL_RE.source, "g"));
      m?.forEach((e) => emails.add(e.toLowerCase()));
      // "Sam Lee <sam@example.com>": the name in front of the address is the person's
      const named = /^\s*"?([^"<@]{2,80}?)"?\s*<[^>]+@[^>]+>/.exec(v);
      if (named && !fromName) fromName = named[1].trim();
    }
    if (/phone|tel|mobile|caller|number/.test(leaf(k))) {
      const d = digits(v);
      if (d.replace(/\D/g, "").length >= 7) phones.add(d);
    }
  }
  const website = firstOf(pairs, /^(website|site|url_site|web|homepage|company_website|domain)$/);
  let domain = website ? domainOf(website) : undefined;
  if (!domain) for (const e of emails) {
    const d = e.split("@")[1];
    if (d && !FREE_MAIL.has(d)) {
      domain = d;
      break;
    }
  }
  const num = (re: RegExp) => {
    const v = firstOf(pairs, re);
    const n = v === undefined ? NaN : Number(String(v).replace(",", "."));
    return Number.isFinite(n) ? n : undefined;
  };
  const known: Known = { emails: [...emails], phones: [...phones] };
  const set = <K extends keyof Known>(k: K, v: Known[K] | undefined) => {
    if (v !== undefined && v !== "") known[k] = v;
  };
  set("domain", domain);
  set("website", website);
  set("company", firstOf(pairs, /^(company|company_name|clinic|clinic_name|business|organisation|organization|practice|customer)$/));
  set("slug", firstOf(pairs, /^(clinic_slug|company_slug|slug)$/));
  set("person", firstOf(pairs, /^(person|name|person_name|contact_name|from_name|full_name|who)$/) ?? fromName);
  set("role", firstOf(pairs, /^(role|title|job|job_title|position)$/));
  set("address", firstOf(pairs, /^(address|postal_address|street)$/));
  set("city", firstOf(pairs, /^(city|town)$/));
  set("rating", num(/^(rating|rating_number|stars)$/));
  set("ratingCount", num(/^(rating_count|reviews|review_count|ratings)$/));
  set("teamSize", firstOf(pairs, /^(team_size|staff|employees|size)$/));
  set("value", num(/^(value|deal_value|amount|price)$/));
  set("seconds", num(/^(duration|duration_s|duration_seconds|seconds|call_seconds)$/));
  // an email in the person field ("Sam <sam@example.com>") is the email, the name before it the person
  if (known.person && EMAIL_RE.test(known.person)) {
    known.emails.push(known.person.match(EMAIL_RE)![0].toLowerCase());
    const n = known.person.replace(EMAIL_RE, "").replace(/[<>"]/g, "").trim();
    if (n) known.person = n;
    else delete known.person;
  }
  return known;
}

const normName = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\b(ltd|limited|the|clinic|clinica|dental|practice|s\.?l\.?|inc)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

// ---------------------------------------------------------------- the store

export interface Packet {
  kind?: unknown;
  at?: unknown;
  summary?: unknown;
  agent?: unknown;
  campaign?: unknown;
  test?: unknown;
  [k: string]: unknown;
}

export interface FiledEvent {
  id: string;
  status: EventStatus;
  kind: string;
  companyId?: string;
  personId?: string;
  opportunityId?: string;
  stage?: Stage;
  outcome?: Outcome;
  note: string;
}

type Row = Record<string, any>;

export function createCrm(db: DB, o: { now?: () => Date } = {}) {
  ensureCrmTables(db);
  const now = () => (o.now ? o.now() : new Date()).toISOString();

  /** file one packet as it came: stored raw, then the center places it. The agent's job ends here. */
  function file(world: string, packet: Packet, source: EventSource): FiledEvent {
    if (!packet || typeof packet !== "object" || Array.isArray(packet)) throw new Error("the packet is an object: what happened and what you know");
    const body = JSON.stringify(packet);
    if (body.length > 20_000) throw new Error("the packet is over 20 KB: send what is known, not whole documents");
    const t = now();
    const at = typeof packet.at === "string" && !Number.isNaN(Date.parse(packet.at)) ? new Date(packet.at).toISOString() : t;
    const id = newId("ev");
    db.prepare(
      `INSERT INTO crm_events (id, tenant_id, at, filed_at, kind, summary, agent, campaign, source, packet, status, test)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'raw', ?)`,
    ).run(id, world, at, t, normalKind(packet.kind ?? packet.type ?? packet.event), clip(packet.summary ?? packet.what, 500) ?? null, clip(packet.agent ?? packet.by, 120) ?? null, clip(packet.campaign, 120) ?? null, source, body, packet.test === true || packet.test === "true" ? 1 : 0);
    return classifyOne(world, id);
  }

  const ev = (id: string) => db.prepare("SELECT * FROM crm_events WHERE id = ?").get(id) as Row | undefined;

  function findPerson(world: string, k: Known): Row | undefined {
    for (const e of k.emails) {
      const p = db.prepare("SELECT * FROM crm_people WHERE tenant_id = ? AND lower(email) = ?").get(world, e) as Row | undefined;
      if (p) return p;
    }
    for (const ph of k.phones) {
      const p = db.prepare("SELECT * FROM crm_people WHERE tenant_id = ? AND phone = ?").get(world, ph) as Row | undefined;
      if (p) return p;
    }
    return undefined;
  }
  function findCompany(world: string, k: Known, person?: Row): [Row | undefined, string] {
    if (person?.company_id) {
      const c = db.prepare("SELECT * FROM crm_companies WHERE id = ?").get(person.company_id) as Row | undefined;
      if (c) return [c, "company by the person"];
    }
    if (k.domain) {
      const c = db.prepare("SELECT * FROM crm_companies WHERE tenant_id = ? AND domain = ?").get(world, k.domain) as Row | undefined;
      if (c) return [c, `company by domain ${k.domain}`];
    }
    if (k.slug) {
      const c = db.prepare("SELECT * FROM crm_companies WHERE tenant_id = ? AND slug = ?").get(world, k.slug) as Row | undefined;
      if (c) return [c, `company by its key ${k.slug}`];
    }
    if (k.company) {
      const want = normName(k.company);
      if (want) {
        const all = db.prepare("SELECT * FROM crm_companies WHERE tenant_id = ? AND name IS NOT NULL").all(world) as Row[];
        const c = all.find((x) => normName(x.name) === want && (!k.city || !x.city || normName(x.city) === normName(k.city)));
        if (c) return [c, `company by name ${k.company}`];
      }
    }
    for (const ph of k.phones) {
      const c = db.prepare("SELECT * FROM crm_companies WHERE tenant_id = ? AND phone = ?").get(world, ph) as Row | undefined;
      if (c) return [c, "company by phone"];
    }
    return [undefined, ""];
  }

  /**
   * the center's one job (his vn_9fe9b8c4, 1 Dec: "we just collect the message ... But we don't update any records. We
   * literally only have an inbox of things that we organize by category"): file the event in the inbox under its category
   * (its kind), and point it at a company or person staff already keep when what it knows matches one. It never makes,
   * fills or moves a company, a person or a lead: a caller saying "I'm Mrs Doubtfire" must never change her record.
   * Only staff change a record. The match is what the packet says, never checked, and the note says so.
   */
  function classifyOne(world: string, id: string): FiledEvent {
    const e = ev(id)!;
    const k = readKnown(JSON.parse(e.packet));
    const notes: string[] = [`inbox: ${e.kind}`];
    const t = now();
    const person = findPerson(world, k);
    if (person) notes.push(k.emails.some((x) => x === String(person.email ?? "").toLowerCase()) ? "person on file by email" : "person on file by phone");
    const [company, how] = findCompany(world, k, person);
    if (how) notes.push(`${how.replace(/^company/, "company on file")}`);
    // the lead staff keep for this company and campaign, shown beside the event, never moved by it
    const opp = company
      ? (db.prepare("SELECT * FROM crm_opportunities WHERE tenant_id = ? AND company_id = ? AND campaign = ? ORDER BY created_at DESC LIMIT 1").get(world, company.id, e.campaign ?? "") as Row | undefined)
      : undefined;
    if (company || person) notes.push("matched on what the packet says, not checked; no record changed");
    else notes.push("no company or person on file matches: kept in the inbox, no record made");
    const note = notes.join("; ");
    db.prepare("UPDATE crm_events SET status = 'classified', company_id = ?, person_id = ?, opportunity_id = ?, classified_at = ?, note = ? WHERE id = ?").run(
      company?.id ?? null,
      person?.id ?? null,
      opp?.id ?? null,
      t,
      note,
      id,
    );
    return { id, status: "classified", kind: e.kind, ...(company ? { companyId: company.id } : {}), ...(person ? { personId: person.id } : {}), ...(opp ? { opportunityId: opp.id, stage: opp.stage, ...(opp.status && opp.status !== "open" ? { outcome: opp.status } : {}) } : {}), note };
  }

  /** the center's pass: every raw or unmatched event of the workspace (from before vn_9fe9b8c4), oldest first, into the inbox. */
  function sweep(world: string, limit = 500): { tried: number; classified: number } {
    const ids = db.prepare("SELECT id FROM crm_events WHERE tenant_id = ? AND status IN ('raw', 'unmatched') ORDER BY at LIMIT ?").all(world, limit) as { id: string }[];
    let n = 0;
    for (const { id } of ids) if (classifyOne(world, id).status === "classified") n++;
    return { tried: ids.length, classified: n };
  }

  // ---------------------------------------------------------------- tracked links (a click is an event)

  function makeLink(world: string, url: unknown, known: unknown, test: boolean): { token: string; path: string } {
    const u = typeof url === "string" ? url.trim() : "";
    if (!/^https:\/\/[^\s]+$/i.test(u) || u.length > 2000) throw new Error("url must be an https address");
    const token = crypto.randomBytes(12).toString("base64url");
    const k = known && typeof known === "object" && !Array.isArray(known) ? JSON.stringify(known).slice(0, 4000) : "{}";
    db.prepare("INSERT INTO crm_links (token, tenant_id, url, known, test, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(token, world, u, k, test ? 1 : 0, now());
    return { token, path: `/l/${token}` };
  }
  /** a click: filed as a raw link_click with what the link knew, then the address to send the browser to. */
  function click(token: string, extra: Record<string, unknown> = {}): string | undefined {
    if (!/^[A-Za-z0-9_-]{8,40}$/.test(token)) return undefined;
    const l = db.prepare("SELECT * FROM crm_links WHERE token = ?").get(token) as Row | undefined;
    if (!l) return undefined;
    file(l.tenant_id, { ...JSON.parse(l.known), ...extra, kind: "link_click", url: l.url, link: token, ...(l.test ? { test: true } : {}) }, "click");
    return l.url;
  }

  // ---------------------------------------------------------------- reading it back (explore and analytics)

  const testClause = (test: "all" | "real" | "test") => (test === "real" ? " AND test = 0" : test === "test" ? " AND test = 1" : "");
  const counts = (world: string, table: string, test: "all" | "real" | "test") =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE tenant_id = ?${testClause(test)}`).get(world) as { n: number }).n;

  function companies(world: string, q = "", test: "all" | "real" | "test" = "all") {
    const like = `%${q.toLowerCase()}%`;
    return db
      .prepare(
        `SELECT c.*, (SELECT COUNT(*) FROM crm_people p WHERE p.company_id = c.id) AS people,
           (SELECT COUNT(*) FROM crm_events e WHERE e.company_id = c.id) AS events,
           (SELECT o.stage FROM crm_opportunities o WHERE o.company_id = c.id ORDER BY o.updated_at DESC LIMIT 1) AS stage,
           (SELECT o.status FROM crm_opportunities o WHERE o.company_id = c.id ORDER BY o.updated_at DESC LIMIT 1) AS deal_status,
           (SELECT o.id FROM crm_opportunities o WHERE o.company_id = c.id ORDER BY o.updated_at DESC LIMIT 1) AS deal_id,
           (SELECT MAX(e.at) FROM crm_events e WHERE e.company_id = c.id) AS last_at
         FROM crm_companies c WHERE c.tenant_id = ?${testClause(test).replace("test", "c.test")}
           AND (? = '' OR lower(COALESCE(c.name, '')) LIKE ? OR lower(COALESCE(c.domain, '')) LIKE ? OR lower(COALESCE(c.city, '')) LIKE ?)
         ORDER BY COALESCE(last_at, c.updated_at) DESC LIMIT 500`,
      )
      .all(world, q, like, like, like) as Row[];
  }
  function company(world: string, id: string) {
    const c = db.prepare("SELECT * FROM crm_companies WHERE tenant_id = ? AND id = ?").get(world, id) as Row | undefined;
    if (!c) return undefined;
    return {
      company: c,
      people: db.prepare("SELECT * FROM crm_people WHERE company_id = ? ORDER BY created_at").all(id),
      opportunities: db.prepare("SELECT * FROM crm_opportunities WHERE company_id = ? ORDER BY created_at DESC").all(id),
      events: db.prepare("SELECT * FROM crm_events WHERE company_id = ? ORDER BY at DESC LIMIT 200").all(id),
    };
  }
  const people = (world: string, test: "all" | "real" | "test" = "all") =>
    db
      .prepare(
        `SELECT p.*, c.name AS company_name, (SELECT COUNT(*) FROM crm_events e WHERE e.person_id = p.id) AS events
         FROM crm_people p LEFT JOIN crm_companies c ON c.id = p.company_id WHERE p.tenant_id = ?${testClause(test).replace("test", "p.test")} ORDER BY p.updated_at DESC LIMIT 500`,
      )
      .all(world) as Row[];
  const events = (world: string, o: { status?: string; test?: "all" | "real" | "test"; limit?: number } = {}) =>
    db
      .prepare(
        `SELECT e.*, c.name AS company_name, p.name AS person_name, p.email AS person_email, op.stage AS stage
         FROM crm_events e LEFT JOIN crm_companies c ON c.id = e.company_id LEFT JOIN crm_people p ON p.id = e.person_id
           LEFT JOIN crm_opportunities op ON op.id = e.opportunity_id
         WHERE e.tenant_id = ?${o.status ? " AND e.status = ?" : ""}${testClause(o.test ?? "all").replace("test", "e.test")} ORDER BY e.at DESC LIMIT ?`,
      )
      .all(...([world, ...(o.status ? [o.status] : []), Math.min(Math.max(o.limit ?? 200, 1), 1000)] as any[])) as Row[];
  const opportunities = (world: string, test: "all" | "real" | "test" = "all") =>
    db
      .prepare(
        `SELECT o.*, c.name AS company_name, p.name AS person_name, (SELECT COUNT(*) FROM crm_events e WHERE e.opportunity_id = o.id) AS events
         FROM crm_opportunities o LEFT JOIN crm_companies c ON c.id = o.company_id LEFT JOIN crm_people p ON p.id = o.person_id
         WHERE o.tenant_id = ?${testClause(test).replace("test", "o.test")} ORDER BY o.updated_at DESC LIMIT 500`,
      )
      .all(world) as Row[];

  /**
   * his analytics: "when we have sent this email, how many people opened the link and how many people had a conversation".
   * Pipedrive's deal conversion funnel: per campaign (its pipeline), how many deals reached each stage and how many were
   * won (a deal counts at every stage up to its own; a won deal at every stage), and events by kind.
   */
  function analytics(world: string, test: "all" | "real" | "test" = "all") {
    const evs = db.prepare(`SELECT kind, status FROM crm_events WHERE tenant_id = ?${testClause(test)}`).all(world) as Row[];
    const deals = db.prepare(`SELECT stage, status, campaign FROM crm_opportunities WHERE tenant_id = ?${testClause(test)}`).all(world) as Row[];
    const steps = [...PIPELINE.map((s) => ({ key: s.key as string, label: s.label })), { key: "won", label: "Won" }];
    const reached = (d: Row) => (d.status === "won" ? steps.length : STAGES.indexOf(d.stage as Stage) + 1);
    const funnel = (ds: Row[]) => steps.map((s, i) => ({ key: s.key, label: s.label, companies: ds.filter((d) => reached(d) > i).length }));
    const byCampaign = new Map<string, Row[]>();
    for (const d of deals) (byCampaign.get(d.campaign ?? "") ?? byCampaign.set(d.campaign ?? "", []).get(d.campaign ?? "")!).push(d);
    const kinds = new Map<string, number>();
    for (const e of evs) kinds.set(e.kind, (kinds.get(e.kind) ?? 0) + 1);
    return {
      totals: {
        companies: counts(world, "crm_companies", test),
        people: counts(world, "crm_people", test),
        events: counts(world, "crm_events", test),
        opportunities: deals.length,
        open: deals.filter((d) => d.status === "open").length,
        won: deals.filter((d) => d.status === "won").length,
        lost: deals.filter((d) => d.status === "lost").length,
        raw: evs.filter((e) => e.status === "raw").length,
        unmatched: evs.filter((e) => e.status === "unmatched").length,
        classified: evs.filter((e) => e.status === "classified").length,
      },
      funnel: funnel(deals),
      campaigns: [...byCampaign.entries()].map(([campaign, ds]) => ({ campaign: campaign || "No campaign named", funnel: funnel(ds) })),
      kinds: [...kinds.entries()].sort((a, b) => b[1] - a[1]).map(([kind, n]) => ({ kind, n })),
    };
  }

  // ---------------------------------------------------------------- Pipedrive's pipeline: the board, a deal, activities

  const NEXT_ACT = `(SELECT a.due_at FROM crm_activities a WHERE a.deal_id = o.id AND a.done_at IS NULL ORDER BY COALESCE(a.due_at, '9999') LIMIT 1)`;
  const NEXT_SUBJ = `(SELECT a.subject FROM crm_activities a WHERE a.deal_id = o.id AND a.done_at IS NULL ORDER BY COALESCE(a.due_at, '9999') LIMIT 1)`;
  const OPEN_ACTS = `(SELECT COUNT(*) FROM crm_activities a WHERE a.deal_id = o.id AND a.done_at IS NULL)`;

  /** the board: one pipeline (a campaign) at a time, its stages left to right, the open deals in each (Pipedrive's default view). */
  function pipeline(world: string, o: { campaign?: string; test?: "all" | "real" | "test" } = {}) {
    const test = o.test ?? "all";
    const camps = db
      .prepare(
        `SELECT campaign, SUM(status = 'open') AS open, COUNT(*) AS deals FROM crm_opportunities WHERE tenant_id = ?${testClause(test)} GROUP BY campaign ORDER BY open DESC, deals DESC`,
      )
      .all(world) as Row[];
    const campaign = o.campaign !== undefined && camps.some((c) => c.campaign === o.campaign) ? o.campaign : (camps[0]?.campaign ?? "");
    const deals = db
      .prepare(
        `SELECT o.*, c.name AS company_name, c.city AS company_city, p.name AS person_name, p.email AS person_email,
           ${NEXT_ACT} AS next_activity_at, ${NEXT_SUBJ} AS next_activity, ${OPEN_ACTS} AS open_activities
         FROM crm_opportunities o LEFT JOIN crm_companies c ON c.id = o.company_id LEFT JOIN crm_people p ON p.id = o.person_id
         WHERE o.tenant_id = ? AND o.campaign = ? AND o.status = 'open'${testClause(test).replace("test", "o.test")}
         ORDER BY COALESCE(o.last_event_at, o.updated_at) DESC LIMIT 2000`,
      )
      .all(world, campaign) as Row[];
    const closed = db
      .prepare(`SELECT status, COUNT(*) AS n FROM crm_opportunities WHERE tenant_id = ? AND campaign = ? AND status != 'open'${testClause(test)} GROUP BY status`)
      .all(world, campaign) as Row[];
    return {
      campaign,
      campaigns: camps.map((c) => ({ campaign: c.campaign, label: c.campaign || "No campaign named", open: c.open, deals: c.deals })),
      stages: PIPELINE,
      deals,
      won: closed.find((c) => c.status === "won")?.n ?? 0,
      lost: closed.find((c) => c.status === "lost")?.n ?? 0,
    };
  }

  /** a deal's own page: its company, person, the stage bar, its activities and its whole history. */
  function deal(world: string, id: string) {
    const d = db
      .prepare(
        `SELECT o.*, c.name AS company_name, p.name AS person_name, p.email AS person_email, p.phone AS person_phone, p.role AS person_role
         FROM crm_opportunities o LEFT JOIN crm_companies c ON c.id = o.company_id LEFT JOIN crm_people p ON p.id = o.person_id WHERE o.tenant_id = ? AND o.id = ?`,
      )
      .get(world, id) as Row | undefined;
    if (!d) return undefined;
    return {
      deal: d,
      stages: PIPELINE,
      company: db.prepare("SELECT * FROM crm_companies WHERE id = ?").get(d.company_id) as Row | undefined,
      people: db.prepare("SELECT * FROM crm_people WHERE company_id = ? ORDER BY created_at").all(d.company_id) as Row[],
      activities: db.prepare("SELECT * FROM crm_activities WHERE deal_id = ? ORDER BY done_at IS NOT NULL, COALESCE(due_at, '9999'), created_at").all(id) as Row[],
      history: db
        .prepare(
          `SELECT e.*, p.name AS person_name, p.email AS person_email FROM crm_events e LEFT JOIN crm_people p ON p.id = e.person_id
           WHERE e.opportunity_id = ? OR (e.company_id = ? AND e.opportunity_id IS NULL) ORDER BY e.at DESC LIMIT 300`,
        )
        .all(id, d.company_id) as Row[],
    };
  }
  const dealRow = (world: string, id: string) => db.prepare("SELECT * FROM crm_opportunities WHERE tenant_id = ? AND id = ?").get(world, id) as Row | undefined;

  /** what a person did on the board lands in the deal's history too, as a classified event of the console. */
  function logOwn(world: string, d: Row, kind: string, summary: string, packet: Record<string, unknown>, by: string) {
    const t = now();
    db.prepare(
      `INSERT INTO crm_events (id, tenant_id, at, filed_at, kind, summary, agent, campaign, source, packet, status, company_id, person_id, opportunity_id, classified_at, note, test)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'console', ?, 'classified', ?, ?, ?, ?, ?, ?)`,
    ).run(newId("ev"), world, t, t, kind, summary, by, d.campaign || null, JSON.stringify(packet), d.company_id, d.person_id ?? null, d.id, t, "set by hand on the board", d.test);
  }

  /** drag a deal to another stage (forward or back, as Pipedrive lets you). */
  function move(world: string, id: string, to: unknown, by = "console") {
    const d = dealRow(world, id);
    if (!d) return undefined;
    if (!isStage(to)) throw new Error(`stage must be one of ${STAGES.join(", ")}`);
    if (d.stage === to && d.status === "open") return d;
    const t = now();
    db.prepare("UPDATE crm_opportunities SET stage = ?, stage_at = ?, status = 'open', closed_at = NULL, lost_reason = NULL, updated_at = ? WHERE id = ?").run(to, t, t, id);
    logOwn(world, d, "stage_changed", `Moved from ${stageLabel(d.stage)} to ${stageLabel(to)}`, { from: d.stage, to }, by);
    return dealRow(world, id);
  }
  /** Won, Lost (with its reason) or Reopen. */
  function setStatus(world: string, id: string, status: unknown, reason?: unknown, by = "console") {
    const d = dealRow(world, id);
    if (!d) return undefined;
    if (status !== "won" && status !== "lost" && status !== "open") throw new Error("status must be won, lost or open");
    const t = now();
    const why = status === "lost" ? (clip(reason, 200) ?? null) : null;
    db.prepare("UPDATE crm_opportunities SET status = ?, closed_at = ?, lost_reason = ?, updated_at = ? WHERE id = ?").run(status, status === "open" ? null : t, why, t, id);
    logOwn(world, d, status === "open" ? "reopened" : status, status === "open" ? "Deal reopened" : status === "won" ? "Deal won" : `Deal lost${why ? `: ${why}` : ""}`, { status, ...(why ? { reason: why } : {}) }, by);
    return dealRow(world, id);
  }
  /** the deal's value (Pipedrive's column totals add these up). */
  function setValue(world: string, id: string, value: unknown, by = "console") {
    const d = dealRow(world, id);
    if (!d) return undefined;
    const v = value === null || value === "" ? null : Number(value);
    if (v !== null && (!Number.isFinite(v) || v < 0 || v > 1e9)) throw new Error("value must be a number of euros, 0 or more");
    db.prepare("UPDATE crm_opportunities SET value = ?, updated_at = ? WHERE id = ?").run(v, now(), id);
    logOwn(world, d, "value_changed", v === null ? "Value cleared" : `Value set to ${v} euros`, { value: v }, by);
    return dealRow(world, id);
  }

  /**
   * Pipedrive's "+ Deal", by a signed-in person only (routes.ts staff()): the company staff name (one already on file by the
   * same name or domain, else a new one), its person when given, and a deal at Loaded. This is the one place a company,
   * person or deal is made; an agent's packet never reaches it (classifyOne only adds an inbox event).
   */
  function addDeal(world: string, b: { company?: unknown; person?: unknown; email?: unknown; phone?: unknown; value?: unknown; campaign?: unknown; test?: unknown }, by: string) {
    const name = clip(b.company, 200);
    if (!name) throw new Error("company: the organization this deal is with");
    const email = clip(b.email, 200)?.toLowerCase();
    if (email && !EMAIL_RE.test(email)) throw new Error("email: one address, like ana@example.com");
    const phone = clip(b.phone, 40) ? digits(String(b.phone)) : undefined;
    const value = b.value === undefined || b.value === null || b.value === "" ? null : Number(b.value);
    if (value !== null && (!Number.isFinite(value) || value < 0 || value > 1e9)) throw new Error("value must be a number of euros, 0 or more");
    const campaign = clip(b.campaign, 120) ?? "";
    const test = b.test === true ? 1 : 0;
    const k: Known = { emails: email ? [email] : [], phones: phone ? [phone] : [], company: name };
    const d = email ? email.split("@")[1] : undefined;
    if (d && !FREE_MAIL.has(d)) k.domain = d;
    const t = now();
    let person = findPerson(world, k);
    let [company] = findCompany(world, k, person);
    if (!company) {
      const cid = newId("co");
      db.prepare(`INSERT INTO crm_companies (id, tenant_id, name, domain, test, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(cid, world, name, k.domain ?? null, test, t, t);
      company = db.prepare("SELECT * FROM crm_companies WHERE id = ?").get(cid) as Row;
    }
    const pname = clip(b.person, 200);
    if (!person && (pname || email || phone)) {
      const pid = newId("pe");
      db.prepare(`INSERT INTO crm_people (id, tenant_id, company_id, name, email, phone, test, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(pid, world, company.id, pname ?? null, email ?? null, phone ?? null, test, t, t);
      person = db.prepare("SELECT * FROM crm_people WHERE id = ?").get(pid) as Row;
    }
    const oid = newId("op");
    db.prepare(
      `INSERT INTO crm_opportunities (id, tenant_id, company_id, person_id, campaign, stage, status, value, title, test, created_at, updated_at, last_event_at, stage_at)
       VALUES (?, ?, ?, ?, ?, 'loaded', 'open', ?, ?, ?, ?, ?, ?, ?)`,
    ).run(oid, world, company.id, person?.id ?? null, campaign, value, company.name ?? name, test, t, t, t, t);
    const deal = dealRow(world, oid)!;
    logOwn(world, deal, "loaded", "Deal added on the board", { company: name, ...(pname ? { person: pname } : {}), ...(value !== null ? { value } : {}) }, by);
    return deal;
  }

  /** plan the next step on a deal: Pipedrive's activity (call, email, meeting, task) with its due time. */
  function addActivity(world: string, a: { dealId?: unknown; type?: unknown; subject?: unknown; dueAt?: unknown; note?: unknown; by?: unknown }) {
    const d = typeof a.dealId === "string" ? dealRow(world, a.dealId) : undefined;
    if (!d) throw new Error("dealId must be one of this workspace's deals");
    const type = (ACTIVITY_TYPES as readonly string[]).includes(String(a.type)) ? String(a.type) : "task";
    const subject = clip(a.subject, 200);
    if (!subject) throw new Error("subject: say what the next step is");
    const due = typeof a.dueAt === "string" && !Number.isNaN(Date.parse(a.dueAt)) ? new Date(a.dueAt).toISOString() : null;
    const id = newId("ac");
    db.prepare(
      `INSERT INTO crm_activities (id, tenant_id, deal_id, company_id, person_id, type, subject, due_at, note, by, test, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, world, d.id, d.company_id, d.person_id ?? null, type, subject, due, clip(a.note, 1000) ?? null, clip(a.by, 120) ?? "console", d.test, now());
    return db.prepare("SELECT * FROM crm_activities WHERE id = ?").get(id) as Row;
  }
  /** tick an activity done (or undo it); done, it becomes part of the deal's history. */
  function doneActivity(world: string, id: string, done = true) {
    const a = db.prepare("SELECT * FROM crm_activities WHERE tenant_id = ? AND id = ?").get(world, id) as Row | undefined;
    if (!a) return undefined;
    db.prepare("UPDATE crm_activities SET done_at = ? WHERE id = ?").run(done ? now() : null, id);
    return db.prepare("SELECT * FROM crm_activities WHERE id = ?").get(id) as Row;
  }
  /** every activity of the workspace with its deal and company, for the Activities list. */
  const activities = (world: string, test: "all" | "real" | "test" = "all") =>
    db
      .prepare(
        `SELECT a.*, c.name AS company_name, p.name AS person_name, o.stage AS deal_stage, o.status AS deal_status
         FROM crm_activities a LEFT JOIN crm_companies c ON c.id = a.company_id LEFT JOIN crm_people p ON p.id = a.person_id
           LEFT JOIN crm_opportunities o ON o.id = a.deal_id
         WHERE a.tenant_id = ?${testClause(test).replace("test", "a.test")} ORDER BY a.done_at IS NOT NULL, COALESCE(a.due_at, '9999'), a.created_at LIMIT 1000`,
      )
      .all(world) as Row[];

  return { file, classifyOne, sweep, makeLink, click, companies, company, people, events, opportunities, analytics, pipeline, deal, addDeal, move, setStatus, setValue, addActivity, doneActivity, activities };
}

export type Crm = ReturnType<typeof createCrm>;

/** one line for an agent: what the center did with its packet. */
export const filedLine = (r: FiledEvent) =>
  `filed ${r.id} (${r.kind}): ${r.status}${r.stage ? `, deal at ${stageLabel(r.stage)}${r.outcome ? `, ${r.outcome}` : ""}` : ""}. ${r.note}`;
