import fs from "node:fs";
import path from "node:path";
import type { Hono } from "hono";
import { credentialWorld } from "./auth/identity.js";
import { DEFAULT_TENANT } from "./db.js";
import type { SpineWriter } from "./inbox/spineWrite.js";
import { workspaceDataDir } from "./workspaceData.js";

/**
 * The daily standup, natively (the owner's note e-b6bad4, 4 Dec: "Can we support this natively?
 * Like, this is like the daily standup ... this is what I have set for day 22nd. And this kind of is injected in the
 * context ... I don't know if this is kind of set living separately from the key results").
 *
 * One file, `docs/day-goal.json` in the workspace's data repo (beside docs/pursuits.json; the repo is the one source,
 * the console only reads it): `current` is today's goal (a few items he set, each open or done), `history` every
 * earlier day's goal and how it ended. Every persona wake opens on it (dayGoalBlock), before the Read first lines.
 * The day turns in Madrid: the first read after midnight ends the old day by itself (rollDay): every item done or
 * `atDayEnd: "close"` closes it; otherwise its open items carry to the new day, numbered one day on. No timer of its own.
 * scripts/day_goal.py is the same for the desk (his chat) and the scripts.
 */
export const DAY_GOAL_FILE = "docs/day-goal.json";
export const DAY_TZ = "Europe/Madrid";
const ITEMS_MAX = 8;
const ITEM_MAX = 140;
const HISTORY_MAX = 120;

export type DayItem = { text: string; done?: boolean; doneAt?: string };
export type DayGoal = {
  /** the day it is for, AAAA-MM-DD in Madrid. */
  date: string;
  /** his sprint day number ("day 22"), when he gave one; each carried day counts one on. */
  day?: number;
  items: DayItem[];
  setAt: string;
  setBy: string;
  /** where he said it (a voice note id, the console, the desk chat). */
  source?: string;
  /** his own words, short. */
  words?: string;
  /** what the day's end does with open items: carry them to tomorrow (default) or close the goal. */
  atDayEnd?: "carry" | "close";
  /** the day the open items were carried from. */
  carriedFrom?: string;
};
export type DayEnd = DayGoal & { endedAt: string; end: "closed" | "carried" | "replaced"; endedBy: string };
export type DayGoalDoc = { about?: string; current: DayGoal | null; history: DayEnd[] };

const ABOUT =
  "Today's goal, the daily standup: what the owner set for the day, read first by every persona wake " +
  "until he closes it; at day end it closes or its open items carry to the next day. Written by the console (Home) and scripts/day_goal.py; history keeps every day.";

/** the date in Madrid, AAAA-MM-DD. */
export function dayOf(now: Date | number = Date.now(), tz = DAY_TZ): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function parseDayGoal(text: string | undefined): DayGoalDoc {
  let raw: unknown;
  try {
    raw = text?.trim() ? JSON.parse(text) : {};
  } catch {
    raw = {};
  }
  const d = isObj(raw) ? raw : {};
  const cur = isObj(d.current) && typeof d.current.date === "string" && Array.isArray(d.current.items) ? (d.current as unknown as DayGoal) : null;
  const history = Array.isArray(d.history) ? (d.history.filter(isObj) as unknown as DayEnd[]) : [];
  return { about: ABOUT, current: cur, history };
}

const out = (doc: DayGoalDoc) => `${JSON.stringify({ about: ABOUT, current: doc.current, history: doc.history.slice(-HISTORY_MAX) }, null, 2)}\n`;

/** clean item texts: trimmed, one line, short, no empties, at most ITEMS_MAX; an Error says why none is left. */
export function cleanItems(items: unknown): string[] {
  const list = (Array.isArray(items) ? items : typeof items === "string" ? items.split("\n") : [])
    .filter((x): x is string => typeof x === "string")
    .map((x) => x.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (!list.length) throw new Error("say at least one thing for today");
  if (list.length > ITEMS_MAX) throw new Error(`keep it to ${ITEMS_MAX} things at most`);
  const long = list.find((x) => x.length > ITEM_MAX);
  if (long) throw new Error(`keep each thing under ${ITEM_MAX} characters`);
  return list;
}

/**
 * the doc after the day turned: a goal of an earlier day ends (closed when every item is done or it says close, else
 * carried: its open items become today's goal, one day on). Unchanged when the goal is today's or there is none.
 */
export function rollDay(doc: DayGoalDoc, now: Date | number = Date.now()): DayGoalDoc {
  const today = dayOf(now);
  const c = doc.current;
  if (!c || c.date >= today) return doc;
  const at = new Date(now).toISOString();
  const open = c.items.filter((i) => !i.done);
  const carry = open.length > 0 && c.atDayEnd !== "close";
  const ended: DayEnd = { ...c, endedAt: at, end: carry ? "carried" : "closed", endedBy: "day end" };
  if (!carry) return { ...doc, current: null, history: [...doc.history, ended] };
  const steps = Math.max(1, Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${c.date}T12:00:00Z`)) / 86_400_000));
  const next: DayGoal = {
    date: today,
    ...(typeof c.day === "number" ? { day: c.day + steps } : {}),
    items: open.map((i) => ({ text: i.text })),
    setAt: c.setAt,
    setBy: c.setBy,
    ...(c.source ? { source: c.source } : {}),
    ...(c.words ? { words: c.words } : {}),
    ...(c.atDayEnd ? { atDayEnd: c.atDayEnd } : {}),
    carriedFrom: c.date,
  };
  return { ...doc, current: next, history: [...doc.history, ended] };
}

export type DayChange =
  | { kind: "set"; items: string[]; by: string; day?: number; source?: string; words?: string }
  | { kind: "item"; index: number; done: boolean }
  | { kind: "close"; by: string }
  | { kind: "atDayEnd"; value: "carry" | "close" };

/** the file text after one change (the day turned first); an Error says why not. */
export function changeDayGoal(text: string | undefined, ch: DayChange, now: Date | number = Date.now()): string {
  const doc = rollDay(parseDayGoal(text), now);
  const at = new Date(now).toISOString();
  const c = doc.current;
  if (ch.kind === "set") {
    const items = cleanItems(ch.items);
    const history = c ? [...doc.history, { ...c, endedAt: at, end: "replaced" as const, endedBy: ch.by }] : doc.history;
    const day = ch.day ?? (c && typeof c.day === "number" ? c.day : undefined);
    const words = ch.words?.replace(/\s+/g, " ").trim().slice(0, 400);
    const next: DayGoal = {
      date: dayOf(now),
      ...(typeof day === "number" && Number.isInteger(day) && day > 0 && day < 10_000 ? { day } : {}),
      items: items.map((t) => ({ text: t })),
      setAt: at,
      setBy: ch.by,
      ...(ch.source ? { source: ch.source.slice(0, 120) } : {}),
      ...(words ? { words } : {}),
      ...(c?.atDayEnd ? { atDayEnd: c.atDayEnd } : {}),
    };
    return out({ ...doc, current: next, history });
  }
  if (!c) throw new Error("there is no goal for today: set one first");
  if (ch.kind === "item") {
    if (!Number.isInteger(ch.index) || ch.index < 0 || ch.index >= c.items.length) throw new Error("no such item today");
    const items = c.items.map((it, i) => (i !== ch.index ? it : ch.done ? { text: it.text, done: true, doneAt: at } : { text: it.text }));
    return out({ ...doc, current: { ...c, items } });
  }
  if (ch.kind === "atDayEnd") return out({ ...doc, current: { ...c, atDayEnd: ch.value } });
  return out({ ...doc, current: null, history: [...doc.history, { ...c, endedAt: at, end: "closed", endedBy: ch.by }] });
}

/** the workspace data folder's file (the data checkout beside the home checkout, or the home checkout itself). */
export const dayGoalPath = (home: string) => path.join(workspaceDataDir(home), DAY_GOAL_FILE);

export function readDayGoal(home: string | undefined, now: Date | number = Date.now()): { doc: DayGoalDoc; stale: boolean } | undefined {
  if (!home) return undefined;
  let text: string | undefined;
  try {
    text = fs.readFileSync(dayGoalPath(home), "utf8");
  } catch {
    return undefined;
  }
  const raw = parseDayGoal(text);
  const doc = rollDay(raw, now);
  return { doc, stale: doc !== raw };
}

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const sayDate = (iso: string) => {
  const d = new Date(`${iso}T12:00:00Z`);
  return `${DOW[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
};

/** the owner's note ("Where is the card I asked for?"): the day goal never parks his own asks. */
export const hisAsksFirst = (owner: string) =>
  `${owner}'s own asks come first, above this goal too: a ready row that carries his ask (his words on it, or ${owner}'s ask, L-37) with no worker is dispatched in this wake even when it moves no item; \`today: none\` is never a reason to leave it waiting.`;

/**
 * the wake's first lines: today's goal, read before the Read first block (every persona, every wake, home world).
 * "" when no goal is set for today.
 */
export function dayGoalBlock(doc: DayGoalDoc | undefined, owner: string, script = "scripts/day_goal.py"): string {
  const c = doc?.current;
  if (!c || !c.items.length) return "";
  const open = c.items.filter((i) => !i.done).length;
  const head = `## Today's goal (${owner}'s daily standup${typeof c.day === "number" ? `, day ${c.day}` : ""}, ${sayDate(c.date)}): ${open ? `${open} of ${c.items.length} open` : "all done"}`;
  return [
    head,
    ...c.items.map((it, i) => `${i + 1}. ${it.done ? "[done] " : ""}${it.text}`),
    ...(c.words ? [`His words${c.source ? ` (${c.source})` : ""}: "${c.words.slice(0, 240)}"`] : []),
    ...(c.carriedFrom ? [`Carried from ${sayDate(c.carriedFrom)}: still open.`] : []),
    `This is what the whole team does today, above key results and every other row: before your usual step, say in your report which item your step moves (\`today: <n>\`) or \`today: none\` and why. An item done: tick it with \`python3 ${script} tick <n>\`. He sets, ticks or closes it on Home or by telling the desk (\`${script} set|tick|close|carry\`); at day end its open items carry to tomorrow.`,
    // his ask sat ready for hours behind a wake that only said `today: none`
    hisAsksFirst(owner),
  ].join("\n");
}

/** the console's reader and writer of today's goal: rolls the day on read (one commit, once), mounts its routes. */
export function createDayGoal(o: { home: () => string | undefined; writer: () => SpineWriter | undefined; who: () => string; now?: () => number; log?: (m: string) => void }) {
  const now = () => o.now?.() ?? Date.now();
  let rolling: Promise<unknown> | undefined;
  const write = async (label: string, ch: DayChange | undefined, msg: string, body: string) => {
    const home = o.home();
    const dir = home ? workspaceDataDir(home) : undefined;
    const writer = o.writer();
    if (!dir || !writer) return { status: 503, body: { error: { code: "no_spine_writer", message: "the console cannot write the repo here; nothing saved" } } };
    let refused = "";
    const w = await writer.edit({
      repoDir: dir,
      path: DAY_GOAL_FILE,
      label,
      verify: false,
      fetchFreshMs: 30_000,
      edit: (text) => {
        let next: string;
        try {
          next = ch ? changeDayGoal(text, ch, now()) : out(rollDay(parseDayGoal(text), now()));
        } catch (e) {
          refused = (e as Error).message;
          return { skip: refused };
        }
        return next === text ? { skip: "already saved" } : { text: next, msg, body };
      },
    });
    if (refused) return { status: 400, body: { error: { code: "bad_change", message: refused } } };
    if (w.status === "skipped" && w.reason === "already saved") return { status: 200, body: { ok: true, ...state() } };
    if (w.status !== "written") return { status: w.status === "skipped" ? 409 : 502, body: { error: { code: "write_failed", message: `not saved: ${w.reason ?? "unknown"}` } } };
    return { status: 200, body: { ok: true, ...(w.sha ? { sha: w.sha } : {}), ...state() } };
  };
  /** today's goal; a day that turned is written back once (fire and forget), the reader already sees the new day. */
  const read = (): DayGoalDoc | undefined => {
    const r = readDayGoal(o.home(), now());
    if (r?.stale && !rolling && o.writer()) {
      rolling = write("day goal: day end", undefined, `${o.who()}'s day goal: day end`, "The day turned in Madrid: the old day's goal closed, or its open items carried to today (docs/day-goal.json history keeps it).")
        .catch((e) => o.log?.(`day goal roll failed: ${(e as Error).message}`))
        .finally(() => (rolling = undefined));
    }
    return r?.doc;
  };
  const state = () => {
    const d = read();
    return { today: dayOf(now()), current: d?.current ?? null, history: (d?.history ?? []).slice(-14).reverse() };
  };
  const block = () => dayGoalBlock(read(), o.who());
  const homeOnly = () => {
    const world = credentialWorld();
    return !world || world === DEFAULT_TENANT;
  };
  const mount = (api: Hono) => {
    api.get("/day-goal", (c) => (homeOnly() ? c.json(state()) : c.json({ error: { code: "not_found", message: "no day goal here" } }, 404)));
    api.post("/day-goal", async (c) => {
      if (!homeOnly()) return c.json({ error: { code: "not_found", message: "no day goal here" } }, 404);
      const b = (await c.req.json().catch(() => ({}))) as { items?: unknown; day?: unknown; words?: unknown };
      let items: string[];
      try {
        items = cleanItems(b.items);
      } catch (e) {
        return c.json({ error: { code: "bad_items", message: (e as Error).message } }, 400);
      }
      const day = typeof b.day === "number" && Number.isInteger(b.day) && b.day > 0 ? b.day : undefined;
      const by = o.who();
      const r = await write("day goal: set", { kind: "set", items, by, day, source: "the console, Home", words: typeof b.words === "string" ? b.words : undefined }, `${by}: today's goal set`, `${by} set today's goal on the console's Home: ${items.join(" · ")}`);
      return c.json(r.body, r.status as 200);
    });
    api.post("/day-goal/item", async (c) => {
      if (!homeOnly()) return c.json({ error: { code: "not_found", message: "no day goal here" } }, 404);
      const b = (await c.req.json().catch(() => ({}))) as { index?: unknown; done?: unknown };
      if (typeof b.index !== "number" || typeof b.done !== "boolean") return c.json({ error: { code: "bad_item", message: "index and done" } }, 400);
      const by = o.who();
      const r = await write("day goal: item", { kind: "item", index: b.index, done: b.done }, `${by}: today's goal item ${b.index + 1} ${b.done ? "done" : "open again"}`, `${by} marked item ${b.index + 1} of today's goal ${b.done ? "done" : "open"} on the console's Home.`);
      return c.json(r.body, r.status as 200);
    });
    api.post("/day-goal/close", async (c) => {
      if (!homeOnly()) return c.json({ error: { code: "not_found", message: "no day goal here" } }, 404);
      const by = o.who();
      const r = await write("day goal: close", { kind: "close", by }, `${by}: today's goal closed`, `${by} closed today's goal on the console's Home; it stays in the history.`);
      return c.json(r.body, r.status as 200);
    });
    api.post("/day-goal/day-end", async (c) => {
      if (!homeOnly()) return c.json({ error: { code: "not_found", message: "no day goal here" } }, 404);
      const b = (await c.req.json().catch(() => ({}))) as { value?: unknown };
      if (b.value !== "carry" && b.value !== "close") return c.json({ error: { code: "bad_value", message: "carry or close" } }, 400);
      const by = o.who();
      const r = await write("day goal: day end", { kind: "atDayEnd", value: b.value }, `${by}: today's goal ${b.value === "carry" ? "carries to tomorrow" : "closes at day end"}`, `${by} chose on the console's Home what the day's end does with today's open items: ${b.value}.`);
      return c.json(r.body, r.status as 200);
    });
  };
  return { read, state, block, mount };
}
