import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { DeskMessage } from "./session.js";
import type { RequestRow } from "./requests.js";

/**
 * Every request of the owner's is on a row a worker picks up before the desk's pass ends: a call's whole transcript, a
 * voice note, a typed line, not only a long voice note with its passes file.
 *
 * Measured on one day: four asks waited 556 min in all between his words and a ready row. On a 40-minute call the desk
 * wrote one part "added to" a row that had gone to his review six minutes before; no worker picks up a review row, so
 * the Delivery Manager filed the follow-up 295 min later. A typed question: the desk promised a card and filed no row
 * (41 min). The passes file's `voice_passes.py placed` gate would have caught the call part all morning, but the desk did
 * not run it: a rule in the prompt alone was skipped.
 *
 * So the console checks it on the desk's own tick (no new timer): once the desk has replied to one of his requests and
 * UNPLACED_AFTER_REPLY_MS passed (its Adds are committed and the request index rescanned), a request on no row, or only on
 * rows in his review or closed, or a call or long note with a part of its passes file on no open row, is looked at again
 * after a pull of the checkouts (UNPLACED_RECHECK_MS: the desk pushes from its own clones) and, still unplaced, comes back
 * to the desk as one console line: place it now, in this pass. Once per request. The hosted request check (every request
 * on a row, at the Delivery Manager's wake, 2 h grace) stays the backstop.
 */
export const UNPLACED_HEAD = "[unplaced]";
/** the desk's Adds commit and the request index rescans (2 min) before a request counts as unplaced. */
export const UNPLACED_AFTER_REPLY_MS = 5 * 60_000;
/** seen unplaced once: the console pulls the checkouts and looks again this much later before it tells the desk. */
export const UNPLACED_RECHECK_MS = 3 * 60_000;
/** older requests are the Delivery Manager's (request_rows.py check); this pass is about the one just answered. */
export const UNPLACED_MAX_AGE_MS = 3 * 60 * 60_000;
/** requests before the release are not brought back (the check's first real case is the first one after it). */
export const UNPLACED_SINCE = "2026-11-30T15:00:00.000Z";
/** a row no worker picks up: in his review or closed (the same list as the passes check's NO_HOME, plus approved). */
export const NO_HOME = /^(done|dropped|superseded|folded|parked|closed|archived|cancel|deferred|approved|(in[ _-]?)?review)/i;
/** his answer on a card (`Feedback on card E907-A26: …`, `Feedback on card wj_…: …`) or on a Mac ticket's question (`✅ Answered q_… on Laptop ticket …`)
 * lands on that card or ticket, which the request index does not read. */
const CARD_FEEDBACK = /^(?:Feedback on card \S|✅ Answered q_[0-9a-f]+ on )/u;

export type Unplaced = { request: string; at: string; words: string; rows: RequestRow[]; /** a call's or long note's parts not placed (voice_passes.py placed). */ parts?: string[] };
export type Answered = { request: string; at: string; words: string };

/** a row a worker picks up: ready, working, blocked, monitoring, a draft he asked for; unknown status counts as open. */
export const openRow = (r: RequestRow) => !r.status || !NO_HOME.test(r.status);

/**
 * His requests in a desk's messages that the desk answered at least UNPLACED_AFTER_REPLY_MS ago, inside the window, not yet
 * brought back (`told`): the ones whose placement is judged now.
 */
export function answeredIn(messages: DeskMessage[], nowMs: number, told: (id: string) => boolean): Answered[] {
  const out: Answered[] = [];
  const seen = new Set<string>();
  const since = Date.parse(UNPLACED_SINCE);
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role !== "user" || m.kind !== "message" || m.from === "console" || !m.request || seen.has(m.request)) continue;
    const at = Date.parse(m.at ?? "");
    if (!Number.isFinite(at) || at < since || nowMs - at > UNPLACED_MAX_AGE_MS || CARD_FEEDBACK.test(m.text)) continue;
    // the desk's first finished reply after it: the pass that should have placed it
    const reply = messages.slice(i + 1).find((x) => x.role === "assistant" && x.kind === "message" && x.status !== "running" && Date.parse(x.at ?? "") >= at);
    const replied = reply ? Date.parse(reply.at ?? "") : NaN;
    if (!Number.isFinite(replied) || nowMs - replied < UNPLACED_AFTER_REPLY_MS) continue;
    seen.add(m.request);
    if (!told(m.request)) out.push({ request: m.request, at: m.at!, words: m.text });
  }
  return out;
}

/**
 * His answered requests that sit on no open row now. `rowsOf` is the request index (undefined = not scanned yet: nothing
 * is judged). A request on an open row may still have a part left on a review row: `partsOf` (desk.ts) judges those.
 */
export function unplacedIn(messages: DeskMessage[], rowsOf: (id: string) => RequestRow[] | undefined, nowMs: number, told: (id: string) => boolean): Unplaced[] {
  const out: Unplaced[] = [];
  for (const a of answeredIn(messages, nowMs, told)) {
    const rows = rowsOf(a.request);
    if (rows && !rows.some(openRow)) out.push({ ...a, rows });
  }
  return out;
}

const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** the one console line for a request still unplaced: what it is, where it sits, what to do now. */
export function unplacedText(u: Unplaced, owner: string): string {
  const where = u.parts?.length
    ? `placed only in part: ${u.parts.length} part${u.parts.length > 1 ? "s" : ""} of it on no row a worker picks up (voice_passes.py placed on its passes file)`
    : u.rows.length
    ? `only on ${u.rows.map((r) => `${r.code} (${r.status ?? "?"})`).join(", ")}: in his review or closed, so no worker picks it up`
    : "on no row";
  const words = clip(u.words.replace(/^🎙[^\n]*\n|^📞[^\n]*\n/u, "").replace(/^(Audio|Recording|Whole transcript)[^\n]*\n/gmu, ""), 240);
  return [
    `${UNPLACED_HEAD} ${owner}'s request ${u.request} (${u.at.slice(11, 16)}Z) is ${where} .`,
    ...(u.parts?.length ? u.parts.map((p) => `- ${p}`) : [`His words: "${words}"`]),
    `Place it now, in this pass, never for a Delivery Manager wake: each point of it on an open row, his words quoted with \`request ${u.request}\` (the New or existing rule; a point on a row in his review or closed becomes a ready row \`follow-up of <that row>\`; a question you answered in the chat: \`request_rows.py place ${u.request} <row> --note "answered in chat"\` on the row it is about). Reply in one line with where it went, links first.`,
  ].join("\n");
}

/**
 * The parts of a call or a long note not yet on a row a worker picks up: the desk's passes file for that request
 * (`<team>/desk/voice-passes/<day>-<request>.json`) checked with `voice_passes.py placed --dry` , each ✗ line.
 * undefined = no passes file (a short note, a typed line) or the check could not run; [] = every part placed.
 */
export function passesPartsOf(o: { reposRoot: () => string | undefined; homeRepo: string; teamRepo?: string; python?: string; timeoutMs?: number }) {
  return (request: string): Promise<string[] | undefined> => {
    const root = o.reposRoot();
    if (!root || !/^(call_[0-9a-f]{8}|vn_[0-9a-f]{8}|e-[0-9a-f]{6}|rec-\d+)$/.test(request)) return Promise.resolve(undefined);
    const dir = path.join(root, o.teamRepo ?? "team", "desk", "voice-passes");
    let file: string | undefined;
    try {
      file = fs.readdirSync(dir).filter((f) => f.endsWith(`-${request}.json`)).sort().pop();
    } catch {
      return Promise.resolve(undefined);
    }
    const script = path.join(root, o.homeRepo, "scripts", "voice_passes.py");
    if (!file || !fs.existsSync(script)) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      execFile(o.python ?? "python3", [script, "placed", path.join(dir, file!), "--root", root, "--dry"], { timeout: o.timeoutMs ?? 60_000, maxBuffer: 1 << 20, encoding: "utf8" }, (err, _out, errOut) => {
        const code = (err as { code?: unknown } | null)?.code;
        if (!err) return resolve([]);
        if (code !== 1) return resolve(undefined); // killed, missing python, a crash: judge nothing
        resolve(String(errOut).split("\n").filter((l) => l.startsWith("✗ ")).map((l) => l.slice(2).trim()));
      });
    });
  };
}
