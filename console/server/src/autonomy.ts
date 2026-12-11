import fs from "node:fs";
import path from "node:path";
import type { Hono } from "hono";
import { credentialWorld } from "./auth/identity.js";
import { DEFAULT_TENANT } from "./db.js";
import { ownerName } from "./identity.js";
import type { SpineWriter } from "./inbox/spineWrite.js";

/**
 * The autonomy dial (blueprint "How much the team starts on its own: the dial"). The owner's chat,
 * 10 Dec 23:30Z: "I want to start with me doing 80 of direction you do 20 suggestion action ... Can we have this setting
 * in the ui? I think we went too fast into autonomy." One setting says how much the team starts without him. It lives in
 * the home repo, docs/blueprint/autonomy.json (the repo is the record, root L-45); only his press on Settings changes it,
 * one commit. Every wake and every worker brief carry the setting in force (autonomyRule), and the console's worker start
 * refuses a row the setting holds (holdOf, 409 `autonomy_hold`).
 */
export const AUTONOMY_FILE = "docs/blueprint/autonomy.json";

export const SETTINGS = ["80-20", "50-50", "20-80"] as const;
export type AutonomySetting = (typeof SETTINGS)[number];
/** the default, and what a missing or broken file reads as: the most careful step (his words: "walk slowly"). */
export const DEFAULT_SETTING: AutonomySetting = "80-20";
export const isSetting = (s: unknown): s is AutonomySetting => typeof s === "string" && (SETTINGS as readonly string[]).includes(s);

export interface SettingInfo {
  id: AutonomySetting;
  /** his direction / team suggestions, in percent */
  his: number;
  team: number;
  label: string;
  /** what the team starts without him */
  starts: string;
  /** what comes to him as a suggestion instead */
  suggests: string;
}
export const SETTING_INFO: Record<AutonomySetting, SettingInfo> = {
  "80-20": {
    id: "80-20",
    his: 80,
    team: 20,
    label: "You direct, we suggest",
    starts: "Only what you asked: a chat line, a voice note, a card note, your answer or your yes.",
    suggests: "Every idea of its own comes to you as a suggestion card. Your yes starts it.",
  },
  "50-50": {
    id: "50-50",
    his: 50,
    team: 50,
    label: "We also take the next planned step",
    starts: "What you asked, plus the next step already on a Plan you saw, one a day per red key result.",
    suggests: "A new idea outside every Plan still comes to you as a suggestion.",
  },
  "20-80": {
    id: "20-80",
    his: 20,
    team: 80,
    label: "We run, you steer",
    starts: "Also its own ideas that move a red key result of yours, inside your red lines. You hear after.",
    suggests: "Only money, publishing, keys and one-way doors still ask you first.",
  },
};

export interface Autonomy {
  setting: AutonomySetting;
  since?: string;
  by?: string;
  words?: string;
}

/** the file's text read as a setting; anything missing or unknown reads as the default (never looser by accident). */
export function parseAutonomy(text: string | undefined): Autonomy {
  try {
    const d = JSON.parse(text ?? "") as Record<string, unknown>;
    if (!isSetting(d.setting)) return { setting: DEFAULT_SETTING };
    const s = (k: string) => (typeof d[k] === "string" && d[k] ? (d[k] as string) : undefined);
    return { setting: d.setting, since: s("since"), by: s("by"), words: s("words") };
  } catch {
    return { setting: DEFAULT_SETTING };
  }
}

/** the file after he turns the dial to `to` (the about line and any other field kept). */
export function autonomyText(text: string | undefined, to: AutonomySetting, day: string, by: string, words?: string): string {
  let d: Record<string, unknown> = {};
  try {
    const p = JSON.parse(text ?? "");
    if (p && typeof p === "object" && !Array.isArray(p)) d = p as Record<string, unknown>;
  } catch {
    /* a new file */
  }
  d.setting = to;
  d.since = day;
  d.by = by;
  if (words) d.words = words;
  else delete d.words;
  return `${JSON.stringify(d, null, 2)}\n`;
}

// ---- the setting in force, read from the home repo (cached by the file's mtime) ----

let homeDir: (() => string | undefined) | undefined;
let cache: { file: string; mtimeMs: number; value: Autonomy } | undefined;
/** where the home repo checkout is (app.ts sets it at boot); unset (tests, a world without it) reads the default. */
export function configureAutonomy(dir: (() => string | undefined) | undefined): void {
  homeDir = dir;
  cache = undefined;
}
export function readAutonomy(repoDir: string | undefined): Autonomy {
  if (!repoDir) return { setting: DEFAULT_SETTING };
  const file = path.join(repoDir, AUTONOMY_FILE);
  try {
    const st = fs.statSync(file);
    if (cache && cache.file === file && cache.mtimeMs === st.mtimeMs) return cache.value;
    const value = parseAutonomy(fs.readFileSync(file, "utf8"));
    cache = { file, mtimeMs: st.mtimeMs, value };
    return value;
  } catch {
    return { setting: DEFAULT_SETTING };
  }
}
export const autonomyNow = (): Autonomy => readAutonomy(homeDir?.());

// ---- what the setting holds ----

/**
 * the owner's words cited in a text: a voice note, chat, call or note id (vn_…, ch_…, call_…, e-xxxxxx), root L-37, "his
 * chat / note / ask / answer / yes …", "approved / asked / relaunched by <owner>", or the owner named before a quote.
 */
export function citesHisWords(text: string, owner: string = ownerName()): boolean {
  const o = owner.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    String.raw`\b(?:vn|ch|call)_[0-9a-f]{6,}\b|\be-[0-9a-f]{6}\b|\bL-37\b|` +
      String.raw`\b(?:his|${o}'?s|the owner'?s)\s+(?:own\s+)?(?:chat|notes?|voice notes?|card notes?|asks?|answer|words?|yes|call|press|feedback|send-?back|ruling|request|message|e-?mail|mail|reply|pick|choice|order|rule|quote|question|idea)\b|` +
      String.raw`\b(?:approved|relaunched|asked|answered|said|requested|picked|chosen|reopened) by (?:${o}|him|the owner)\b|` +
      String.raw`\b${o}\b[^|]{0,40}["“]`,
    "i",
  );
  return re.test(text);
}
/** a row that is the next step of a Plan he saw (the 50/50 step): it names the plan it comes from. */
export const PLAN_STEP = /\b(?:plan step|next step (?:on|of) (?:the|its|a) plan|(?:on|from) (?:the|its) plan(?: tab)?|plan's next step|Plan tab)\b/i;

/** what decides a hold: whether the row (or a line naming it) cites his words, and whether it is a planned step. */
export interface RowSource {
  cites: boolean;
  planStep: boolean;
}

/** why the setting holds this row (it becomes a suggestion for his yes, never a started worker), or undefined. */
export function holdOf(setting: AutonomySetting, src: RowSource): string | undefined {
  if (src.cites || setting === "20-80") return undefined;
  if (setting === "50-50" && src.planStep) return undefined;
  const info = SETTING_INFO[setting];
  return (
    `the autonomy dial is at ${info.his}/${info.team} (${info.label}): this row cites none of ${ownerName()}'s words` +
    (setting === "50-50" ? " and is no step of a Plan he saw" : "") +
    `, so it is a suggestion for his yes, not started. Keep it draft and offer it as one idea card in his inbox (its row named); his yes readies it with a Decisions row quoting him.`
  );
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ROW_CODE = /^[A-Z][A-Z0-9]*-[A-Z]*\d+[a-z]?$/;

/**
 * rows' sources in a repo, its spines read once: each row's ledger line and every other line of its spine that names it
 * (a Decisions row citing him). A row found in no spine is left out.
 */
export function rowSources(repoDir: string | undefined, rows: string[], owner: string = ownerName()): Map<string, RowSource> {
  const out = new Map<string, RowSource>();
  const want = rows.filter((r) => ROW_CODE.test(r));
  if (!repoDir || !want.length) return out;
  const dir = path.join(repoDir, "docs", "spines");
  let files: string[];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".md"));
  } catch {
    return out;
  }
  for (const f of files) {
    const left = want.filter((r) => !out.has(r));
    if (!left.length) break;
    let text: string;
    try {
      text = fs.readFileSync(path.join(dir, f), "utf8");
    } catch {
      continue;
    }
    const lines = text.split("\n");
    for (const row of left) {
      if (!text.includes(row)) continue;
      const own = lines.find((l) => new RegExp(String.raw`^\|\s*${esc(row)}\s*\|`).test(l));
      if (!own) continue;
      const code = new RegExp(String.raw`(?<![\w-])${esc(row)}(?![\w-])`);
      out.set(row, { cites: lines.some((l) => code.test(l) && citesHisWords(l, owner)), planStep: PLAN_STEP.test(own) });
    }
  }
  return out;
}
export const rowSource = (repoDir: string | undefined, row: string, owner: string = ownerName()): RowSource | undefined => rowSources(repoDir, [row], owner).get(row);

/**
 * the wake's list of ready rows the dial holds: a manager that dispatches through its own pick (never the console's
 * worker start) reads here which rows it must not start. Empty when none is held.
 */
export function heldRowsSection(repoDir: string | undefined, rows: string[], a: Autonomy = autonomyNow()): string {
  if (a.setting === "20-80" || !rows.length) return "";
  const src = rowSources(repoDir, rows);
  const held = rows.filter((r) => src.has(r) && holdOf(a.setting, src.get(r)!));
  if (!held.length) return "";
  const i = SETTING_INFO[a.setting];
  return [
    `## Held by the autonomy dial (${i.his}/${i.team})`,
    `These ready rows cite none of ${ownerName()}'s words${a.setting === "50-50" ? " and are no step of a Plan he saw" : ""}: never start them (no pick, no delegate_task, no console worker). ` +
      "Set each back to `draft` and offer it as one idea card in his inbox (its row named); his yes readies it with a Decisions row quoting him. A row that does carry his ask: add his words to it (quote, vn_/ch_ id), then start it.",
    ...held.map((r) => `- ${r}`),
  ].join("\n");
}

/** the console's worker start: why the dial holds `row`, or undefined (a row it cannot find is not held: its brief says). */
export function workerHold(repoDir: string | undefined, row: string, a: Autonomy = autonomyNow()): string | undefined {
  if (a.setting === "20-80") return undefined;
  const src = rowSource(repoDir, row);
  return src ? holdOf(a.setting, src) : undefined;
}

/** the line every wake and every worker brief carries: the setting in force and what it lets the team start. */
export function autonomyRule(a: Autonomy = autonomyNow()): string {
  const i = SETTING_INFO[a.setting];
  const who = ownerName();
  const head = `Autonomy dial: ${i.his}/${i.team}, ${i.label.toLowerCase()} (set by ${a.by ?? who}${a.since ? ` on ${a.since}` : ""} on the console's Settings page; ${AUTONOMY_FILE}). `;
  const suggest =
    "file it as a `draft` row (never ready, never started) and offer it as one `idea` card in his inbox (POST /api/inbox/team-cards, kind idea, `row` the draft; three a day at most, the best ones first, the rest stay drafts); " +
    "his yes readies it with a Decisions row quoting him (root L-37). The console refuses to start a worker on a row the dial holds (409 autonomy_hold).";
  if (a.setting === "80-20")
    return (
      head +
      `Start only work that comes from ${who}'s words: a chat line, voice note, card note, his answer or his yes, and the row cites them (his quote, a vn_/ch_/call_ id, or "his chat/note/answer …"). ` +
      `Every idea of your own (a gap you found, a follow-up he did not ask for, a timer's find, a step his words do not name): ${suggest}`
    );
  if (a.setting === "50-50")
    return (
      head +
      `Start work from ${who}'s words, and the next step already written on a Plan he saw, at most one a day per red key result (its row says \`plan step\`). ` +
      `Any other idea of your own: ${suggest}`
    );
  return head + `Start work from ${who}'s words and your own ideas that move a red key result of his, inside his red lines, and tell him after. Money, publishing, keys and one-way doors still ask first.`;
}

/** the wake's one line (its prompt is kept short): the setting, the hold, and where the whole rule is served. */
export function autonomyLine(a: Autonomy = autonomyNow()): string {
  const i = SETTING_INFO[a.setting];
  if (a.setting === "20-80") return `Autonomy dial ${i.his}/${i.team} (${i.label.toLowerCase()}): the whole rule at \`/api/wake-rules?part=autonomy\`.`;
  return `Autonomy dial ${i.his}/${i.team} (${i.label.toLowerCase()}): start only what his words ask${a.setting === "50-50" ? " or a Plan step" : ""}; an idea of your own is a draft row and one idea card for his yes, never started. Whole rule: \`/api/wake-rules?part=autonomy\`.`;
}

// ---- the routes ----

export interface AutonomyView extends Autonomy {
  settings: SettingInfo[];
  file: string;
}
export const autonomyView = (a: Autonomy): AutonomyView => ({ ...a, settings: SETTINGS.map((s) => SETTING_INFO[s]), file: AUTONOMY_FILE });

/**
 * GET /api/autonomy (the setting and the three steps), PUT /api/autonomy {setting} (only the owner, from the console page:
 * `refuse` says why not). The home world only: a customer world has no dial of ours.
 */
export function mountAutonomy(
  api: Hono,
  o: { writer?: SpineWriter; repo: () => string | undefined; who: () => string; refuse: (header: (n: string) => string | undefined) => string | undefined },
): void {
  const home = () => {
    const w = credentialWorld();
    return !w || w === DEFAULT_TENANT;
  };
  api.get("/autonomy", (c) => (home() ? c.json(autonomyView(readAutonomy(o.repo()))) : c.json({ error: { code: "not_found", message: "no dial here" } }, 404)));
  api.put("/autonomy", async (c) => {
    if (!home()) return c.json({ error: { code: "not_found", message: "no dial here" } }, 404);
    const refused = o.refuse((n) => c.req.header(n));
    if (refused) return c.json({ error: { code: "owner_only", message: `only ${ownerName()} turns the dial, from the console page` } }, 403);
    const b = (await c.req.json().catch(() => ({}))) as { setting?: unknown; words?: unknown };
    if (!isSetting(b.setting)) return c.json({ error: { code: "bad_setting", message: `setting is one of ${SETTINGS.join(", ")}` } }, 400);
    const to = b.setting;
    const words = typeof b.words === "string" && b.words.trim() ? b.words.trim().slice(0, 500) : undefined;
    const dir = o.repo();
    if (!dir || !o.writer) return c.json({ error: { code: "no_spine_writer", message: "the console cannot write the repo here; nothing saved" } }, 503);
    const by = o.who();
    const info = SETTING_INFO[to];
    const w = await o.writer.edit({
      repoDir: dir,
      path: AUTONOMY_FILE,
      label: `autonomy dial ${to}`,
      verify: false,
      fetchFreshMs: 30_000,
      edit: (text, date) => {
        if (parseAutonomy(text).setting === to && text.trim()) return { skip: "already saved" };
        return {
          text: autonomyText(text, to, date, by, words),
          msg: `${by}: autonomy dial set to ${info.his}/${info.team} (${info.label})`,
          body: `${by} turned the autonomy dial on the console's Settings page. From now every wake and worker brief reads ${info.his}/${info.team}: ${info.starts} ${info.suggests}`,
        };
      },
    });
    if (w.status === "skipped" && w.reason === "already saved") return c.json(autonomyView(readAutonomy(dir)));
    if (w.status !== "written")
      return c.json({ error: { code: w.status === "skipped" ? "write_skipped" : "write_failed", message: `not saved: ${w.reason ?? "unknown"}` } }, w.status === "skipped" ? 409 : 502);
    return c.json({ ...autonomyView(readAutonomy(dir)), ...(w.sha ? { sha: w.sha } : {}) });
  });
}
