import type { DB } from "../db.js";
import { ownerName } from "../identity.js";
import { asksChoice, asksNext, KEEPS } from "./cardKind.js";
import { CLOSED_BY_PRESS, heldAsRepeat, type ReviewVerdict } from "./rows.js";
import { holdLimitMs } from "../tickets/ticketQueue.js";

/**
 * E948-S253 (the owner, chat 5 Dec ~17:10Z: "I asked for itinerary ideas, can't see anything ... Did we lose? Why we
 * continue to lose things? Diagnose." and "I'm tired of asking for things I need and they not showing up"): a card he
 * asked for never vanishes from his inbox, even for a minute.
 *
 * Two ways it vanished (E907-S3, 5 Dec): its Delivery manager sent the row back for a second iteration while he had not
 * pressed it (the row left `review`, so the card left his inbox), and then the review gate held the new version for a
 * card field (a held card goes back to its team and shows him nothing). Now:
 *
 *   updating  a card he was shown left review without his press and its row is still open: the last version he was
 *             shown stays in his inbox, its buttons off, with one line "being updated, new version at ~HH:MM".
 *   checking  the review gate holds a row he asked for (or a new version of a card he was shown): the last version he
 *             was shown stays, with the line "ready, being checked, back in minutes"; when he was never shown one, ONE
 *             quiet line with its subject only (never the failing card itself).
 *
 * Either turns red past its limit (held over 30 minutes; a new version over an hour late); the real card takes its
 * place the moment the gate passes it. A kept card drops when he pressed it, the row closed, or the row is gone.
 * Record: review_kept, one line per card id (the last version shown, when it was shown, when it was first held).
 * The console's DB is only a cache (root L-45): losing the table loses only what was shown before, never a row.
 */

export type KeptKind = "updating" | "checking";

export interface KeptMark {
  kind: KeptKind;
  /** when the card left his list (updating) or was first held (checking), ISO. */
  since: string;
  /** when the new version is expected back, ISO (since + the limit). */
  backBy: string;
  /** past backBy: the line turns red. */
  late: boolean;
  /** the subject the quiet line names. */
  subject: string;
  /** false: he was never shown a version, so only the quiet line shows. */
  shown: boolean;
  /**
   * E948-S263 (the owner, chat 6 Dec ~19:10Z, on the held Milan phone card he asked for "As top priority", drawn under Done
   * while Decisions showed 0: "shouldnt this be in proper urgent???"): a quiet line has no face, so it carries where the held
   * card belongs: in Urgent when the card is urgent, in Decisions when it asks him a choice. Never the card's own words.
   */
  urgent?: boolean;
  decision?: boolean;
}

/** a button that only sends words back (web lib/cardKind FEEDBACK_OPTION). */
const FEEDBACK_OPTION = /^[^:]*:\s*(?:say|tell|change|give|write|send)\b|^(?:change it|not quite|tell us)\b/i;
/** the held card is urgent (its `ready` says urgent: labelled, his urgent words or his top priority). */
export const heldUrgent = (face: KeepItem["face"]): boolean => face?.ready?.why === "urgent";
/** the held card asks him a choice (as web lib/cardKind `isDecisionCard`, keep the two alike). */
export function heldDecision(face: KeepItem["face"]): boolean {
  if (!face) return false;
  const own = (face.options ?? []).filter((o) => /^[^:]{1,30}:\s*\S/.test(o));
  const real = own.filter((o) => !FEEDBACK_OPTION.test(o.trim()));
  if (own.length >= 2 && real.length >= 2) return true;
  if (own.length >= 2) return asksNext(face.decision) || (asksChoice(face.decision) && !real.some((r) => KEEPS.test(r)));
  return asksChoice(face.decision);
}

/**
 * a gate hold lasts at most this long, the same for every card (E948-S266, the owner 6 Dec: "Only one path and it's the
 * same path for everybody"): past it, a held card with a link to open reaches him as it is, marked by one line saying what
 * the check found (as an ask's dry-run hold, inbox/askDryRun.ts HOLD_LIMIT_MS); a held card with no link stays a red
 * quiet line, and inbox_census names it to its owner.
 */
export const HELD_LATE_MS = holdLimitMs(false);
/**
 * E948-S294: the hold is per card: an urgent card's lasts at most its ticket's answer_ready step (4 minutes), every
 * other card's HELD_LATE_MS (tickets/ticketQueue.ts holdLimitMs). The line a card that reached him past its hold carries
 * (its owner still tidies what the check found), the same for both.
 */
export const LANDED_NOTE = "Reached you before its check passed, so it comes to you as it is.";
/** the line a card held only for its wording carries: it reached him at once (landsAtOnce). */
export const WORDING_NOTE = "Reached you at once, as it is: its wording is still being tidied by the team.";
const linkOf = (face: KeepItem["face"]) => (/^https?:\/\/\S+/.test(face?.evidence?.url ?? "") ? face!.evidence!.url! : "");

/**
 * E948-S266: a hold for the card's wording alone (word counts, a picture, a pointed link: `needs-rewriting`, never a repeat
 * of another card and never a row that has not said `confirm`) does not hide a card that has a link to open: it reaches him
 * at once, marked, the same for every card; its owner tidies the words after. Only the content checks (the quality check,
 * the evidence rule) hold, at most HELD_LATE_MS.
 */
export function landsAtOnce(v: { kind: string; problems?: string[] }, face: KeepItem["face"]): boolean {
  if (v.kind !== "needs-rewriting" || !linkOf(face)) return false;
  if (heldAsRepeat(v as ReviewVerdict)) return false;
  return !(v.problems ?? []).some((p) => /says neither `confirm|sent this card back/.test(p));
}

/** E948-S266: a card held past HELD_LATE_MS, or held for its wording only, takes his press like any card (review.ts notACard). */
export function heldPastLimit(db: DB, world: string, id: string, now: Date, limitMs: number = HELD_LATE_MS): boolean {
  try {
    ensureKept(db);
    const r = db.prepare("SELECT held_at FROM review_kept WHERE world = ? AND id = ? AND held_at IS NOT NULL").get(world, id) as { held_at: string } | undefined;
    return !!r && now.getTime() - Date.parse(r.held_at) >= limitMs;
  } catch {
    return false;
  }
}
/** a rework's new version is expected within this. */
export const REWORK_BACK_MS = 60 * 60_000;

/** a row status that closes the card for good (his press, a fold, a self-close, a denial). */
export const KEPT_CLOSED = /^(done|superseded|cancelled|canceled|moved|closed|parked|folded)\b/i;

/** the row is closed, gone, or moved by his own press (`active (iteration 2, relaunched by <owner> …)`): nothing to keep. */
export function settled(status: string | undefined): boolean {
  if (status === undefined) return true;
  const s = status.trim();
  if (KEPT_CLOSED.test(s)) return true;
  const m = CLOSED_BY_PRESS.exec(s);
  return !!m && m[1] === ownerName();
}

/**
 * A row he asked for: his voice note, chat, note or card, his ask (`<owner>'s ask`, `his ask`, a `request` id), as the
 * dispatch line or the title says it.
 */
export function hisAsk(text: string): boolean {
  const o = ownerName().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\bvn_[0-9a-f]{6,}|\\brequest (?:vn_|req_|chat|r-)|\\bhis (?:ask|chat|voice note|words|note|card note|request)\\b|\\b${o}(?:'s|’s) (?:ask|chat|voice note|words|note|request)\\b`, "i").test(text);
}

/** The card's subject for the quiet line: its topic, else its title's first words. */
export function subjectOf(i: { title: string; face?: { about?: string; name?: string; title?: string } }): string {
  const s = (i.face?.about || i.face?.name || i.face?.title || i.title || "").replace(/\s+/g, " ").trim();
  const words = s.split(" ");
  return words.length > 10 ? `${words.slice(0, 10).join(" ")}…` : s;
}

export function ensureKept(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS review_kept (
      world TEXT NOT NULL DEFAULT '',
      id TEXT NOT NULL,
      repo TEXT NOT NULL,
      path TEXT NOT NULL,
      ref TEXT NOT NULL,
      item TEXT,
      shown_at TEXT,
      seen_at TEXT,
      held_at TEXT,
      subject TEXT,
      test INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (world, test, id)
    );
  `);
}

interface KeptRow {
  id: string;
  repo: string;
  path: string;
  ref: string;
  item: string | null;
  shown_at: string | null;
  seen_at: string | null;
  held_at: string | null;
  subject: string | null;
  test: number;
}

/** what keep() needs of a list item (ReviewItem, kept loose so tests stay small). */
export interface KeepItem {
  id: string;
  ref: string;
  repo: string;
  path: string;
  title: string;
  status: string;
  state: string;
  summary?: string;
  verdict: { kind: string };
  snoozedUntil?: string;
  backlogSince?: string;
  test?: boolean;
  kind?: string;
  face?: { about?: string; name?: string; title?: string; source?: string; ready?: { why?: string } | null; decision?: string; options?: string[]; evidence?: { url?: string } };
  inboxSince?: string;
  createdAt?: string;
  kept?: KeptMark;
}

export interface KeepDeps {
  db: DB;
  now: () => Date;
  /** the row's Status cell now (undefined when the spine has no such row any more). */
  statusOf: (repo: string, path: string, ref: string) => string | undefined;
  /** he pressed this card at or after `since` (any press: complete, feedback, snooze, park). */
  pressedSince: (id: string, since: string) => boolean;
  /** the TEST list: TEST rows count (they are skipped on every production list). */
  test?: boolean;
  /** the world whose inbox this is: each world keeps only its own cards. */
  world?: string;
  /** the page the row's card file points at (its `evidence:` link), so a quiet line still opens a page. */
  pageOf?: (repo: string, ref: string) => string | undefined;
  /**
   * E948-S275: the row's title carries the urgent label now (ready.ts rowLabelledUrgent). A quiet line of a row gone back to
   * work has no card face, so its row's own label places it: a request the desk filed `URGENT: …` stays in his Urgent.
   */
  urgentOf?: (repo: string, path: string, ref: string) => boolean;
}

const HELD = (i: KeepItem) => i.verdict.kind === "needs-evidence" || i.verdict.kind === "needs-rewriting" || i.verdict.kind === "fails-qc" || (i.verdict.kind === "card" && i.state !== "review");

/**
 * Remember the cards he is shown now, and answer the cards to keep showing: every card he was shown that left his list
 * unpressed while its row is open, and a quiet line for each row he asked for that the gate holds before he ever saw it.
 * `shown` are his list's cards, `all` every row in review (held ones too). Never throws: a failure keeps nothing.
 */
export function keep<T extends KeepItem>(d: KeepDeps, shown: T[], all: T[]): T[] {
  try {
    ensureKept(d.db);
    const W = d.world ?? "";
    const T = d.test ? 1 : 0;
    const at = d.now().toISOString();
    const up = d.db.prepare(
      `INSERT INTO review_kept (world, id, repo, path, ref, item, shown_at, seen_at, held_at, subject, test) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
       ON CONFLICT(world, test, id) DO UPDATE SET repo = excluded.repo, path = excluded.path, ref = excluded.ref, item = excluded.item,
         shown_at = COALESCE(review_kept.shown_at, excluded.shown_at), seen_at = excluded.seen_at, held_at = NULL, subject = excluded.subject`,
    );
    const ids = new Set<string>();
    for (const i of shown) {
      if ((i.test && !d.test) || i.kind === "post" || i.verdict.kind !== "card" || i.state !== "review") continue;
      ids.add(i.id);
      // a snoozed or backlog card is his choice or not his card: nothing to keep
      if (i.snoozedUntil || i.backlogSince) continue;
      const { kept: _k, ...plain } = i;
      up.run(W, i.id, i.repo, i.path, i.ref, JSON.stringify(plain), i.inboxSince ?? at, at, subjectOf(i), T);
    }
    const byId = new Map(all.map((i) => [i.id, i]));
    const rows = d.db.prepare("SELECT * FROM review_kept WHERE world = ? AND test = ?").all(W, T) as unknown as KeptRow[];
    const known = new Map(rows.map((r) => [r.id, r]));
    const del = d.db.prepare("DELETE FROM review_kept WHERE world = ? AND test = ? AND id = ?");
    const drop = { run: (id: string) => del.run(W, T, id) };
    const setHeld = d.db.prepare("UPDATE review_kept SET held_at = ? WHERE world = ? AND test = ? AND id = ?");
    const held = { run: (at2: string, id: string) => setHeld.run(at2, W, T, id) };
    const out: T[] = [];
    const nowMs = d.now().getTime();
    const mark = (kind: KeptKind, since: string, subject: string, shownBefore: boolean, urgent = false): KeptMark => {
      const backBy = new Date(new Date(since).getTime() + (kind === "checking" ? holdLimitMs(urgent) : REWORK_BACK_MS)).toISOString();
      return { kind, since, backBy, late: nowMs > new Date(backBy).getTime(), subject, shown: shownBefore };
    };
    for (const r of rows) {
      if (ids.has(r.id)) continue;
      const cur = byId.get(r.id);
      // he pressed it since it reached him: his press moved it, nothing to keep
      if (r.shown_at && d.pressedSince(r.id, r.shown_at)) {
        drop.run(r.id);
        continue;
      }
      if (cur && (cur.snoozedUntil || cur.backlogSince || (cur.test && !d.test))) {
        drop.run(r.id);
        continue;
      }
      if (cur && cur.verdict.kind === "closes-itself") {
        drop.run(r.id);
        continue;
      }
      let kind: KeptKind;
      if (cur && HELD(cur)) kind = "checking";
      else {
        const s = d.statusOf(r.repo, r.path, r.ref);
        if (settled(s)) {
          drop.run(r.id);
          continue;
        }
        kind = "updating";
      }
      const since = r.held_at ?? at; // first noticed off his list (the list runs every minute)
      if (!r.held_at) held.run(since, r.id);
      if (!r.item) {
        // a quiet line recorded before (never shown): still held, or gone back to work; rebuilt below from `cur`
        if (!cur) {
          // gone back to work before he ever saw a version: the quiet line stays until it comes back or closes
          const s = d.statusOf(r.repo, r.path, r.ref);
          if (settled(s)) {
            drop.run(r.id);
            continue;
          }
        }
        continue;
      }
      const last = JSON.parse(r.item) as T;
      const m = mark(kind, since, subjectOf(last), true, heldUrgent(cur?.face ?? last.face) || labelOf(d, r));
      // (the owner, 7 Dec, on a card held 9 h: "I cannot click anything"): the 30-minute cap is the same for a
      // card he was shown before: past it, its current version with a link reaches him as it is, marked, like a quiet line
      if (kind === "checking" && cur && m.late && linkOf(cur.face)) {
        out.push(landed(cur, since, LANDED_NOTE));
        continue;
      }
      out.push({ ...last, kept: m });
    }
    // a row he asked for that the gate holds before he ever saw a version: one quiet line (never the card itself)
    const quiet = d.db.prepare(
      `INSERT INTO review_kept (world, id, repo, path, ref, item, shown_at, seen_at, held_at, subject, test) VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?)
       ON CONFLICT(world, test, id) DO NOTHING`,
    );
    for (const i of all) {
      if (ids.has(i.id) || (i.test && !d.test) || i.kind === "post" || !HELD(i) || i.snoozedUntil || i.backlogSince) continue;
      const r = known.get(i.id);
      if (r?.item) continue; // its last shown version is kept above
      if (!hisAsk(`${i.title} ${i.summary ?? ""} ${i.face?.source ?? ""}`)) continue;
      quiet.run(W, i.id, i.repo, i.path, i.ref, at, subjectOf(i), T);
      const since = r?.held_at ?? at;
      if (!r?.held_at) held.run(since, i.id);
      const m = mark("checking", since, subjectOf(i), false, heldUrgent(i.face) || labelOf(d, i));
      // E948-S266, one path: past the hold limit a card with a link reaches him as it is (urgent or not; its label only
      // places it), marked; the check's findings stay its owner's to tidy
      if ((m.late && linkOf(i.face)) || landsAtOnce(i.verdict, i.face)) {
        out.push(landed(i, since, m.late ? LANDED_NOTE : WORDING_NOTE));
        continue;
      }
      out.push(quietLine(i, pageFor(d, i), { ...m, ...(heldUrgent(i.face) ? { urgent: true } : {}), ...(heldDecision(i.face) ? { decision: true } : {}) }));
    }
    // quiet lines of rows that went back to work before he ever saw a version
    for (const r of rows) {
      if (r.item || ids.has(r.id) || byId.has(r.id)) continue;
      const s = d.statusOf(r.repo, r.path, r.ref);
      if (settled(s)) {
        drop.run(r.id);
        continue;
      }
      if (/^review\b/i.test(s!.trim())) continue;
      const since = r.held_at ?? at;
      const q = { id: r.id, ref: r.ref, repo: r.repo, path: r.path, title: r.subject ?? r.ref, status: s, state: "pending_live", verdict: { kind: "card" } } as T;
      out.push(quietLine(q, pageFor(d, q), { ...mark("updating", since, r.subject ?? r.ref, false), ...(labelOf(d, r) ? { urgent: true } : {}) }));
    }
    return out;
  } catch {
    return [];
  }
}

/** the row's own urgent label (never throws: an unreadable row is not urgent). */
function labelOf(d: KeepDeps, r: { repo: string; path: string; ref: string }): boolean {
  try {
    return !!d.urgentOf?.(r.repo, r.path, r.ref);
  } catch {
    return false;
  }
}

/** the one page a quiet line opens: the held card's own link, else the row's card file's; none when neither has one. */
function pageFor(d: KeepDeps, i: KeepItem): string | undefined {
  const own = linkOf(i.face);
  if (own) return own;
  try {
    return d.pageOf?.(i.repo, i.ref) || undefined;
  } catch {
    return undefined;
  }
}

/**
 * The quiet line: the row's ids and its subject, never the failing card's face or summary; it keeps the one page the
 * card opens, so no card in his inbox is without a page (the owner, 6 Dec: "never want to see a card that has no URL").
 */
/** a held card that reaches him as it is, marked by one line saying what the check found (E948-S266). */
function landed<T extends KeepItem>(i: T, since: string, note: string): T {
  const v = i.verdict as { reason?: string; problems?: string[] };
  const found = [v.reason, ...(v.problems ?? [])].filter(Boolean).join("; ");
  return { ...i, state: "review", verdict: { kind: "card", reason: `${note}${found ? ` The check found: ${found}` : ""}`.slice(0, 800) }, landed: { since, note }, inboxSince: laterOf(i.inboxSince, since) } as T;
}

/**
 * (the owner, 7 Dec: "Why are the buttons disabled here?"): a card he was shown that is kept in his inbox (being
 * checked or updated) takes his press on what he sees: its buttons are never off.
 */
export function shownKept(db: DB, world: string, id: string): boolean {
  try {
    ensureKept(db);
    return !!db.prepare("SELECT 1 FROM review_kept WHERE world = ? AND id = ? AND item IS NOT NULL").get(world, id);
  } catch {
    return false;
  }
}

function quietLine<T extends KeepItem>(i: T, page: string | undefined, kept: KeptMark): T {
  return {
    id: i.id,
    ref: i.ref,
    repo: i.repo,
    path: i.path,
    title: kept.subject,
    status: i.status,
    state: "review",
    verdict: { kind: "card" },
    links: page ? [{ url: page, title: "Open the page" }] : [],
    liveUrl: page ?? "",
    createdAt: kept.since,
    inboxSince: kept.since,
    closes: { row: i.ref, epic: "", openRows: [], openAsks: [] },
    kept,
    ...(i.test ? { test: true } : {}),
    ...((i as { milestoneId?: string }).milestoneId ? { milestoneId: (i as { milestoneId?: string }).milestoneId } : {}),
  } as unknown as T;
}

/** The line the card shows, in plain words (the web formats the time in his zone; this is the API's and census's). */
export function keptLine(k: KeptMark, hhmm: (iso: string) => string = (s) => s.slice(11, 16)): string {
  if (k.kind === "checking") return k.late ? `${k.subject}: ready, still being checked since ${hhmm(k.since)}, the team was told` : `${k.subject}: ready, being checked, back in minutes (held ${hhmm(k.since)})`;
  return k.late ? `Being updated since ${hhmm(k.since)}, new version late, the team was told` : `Being updated, new version at ~${hhmm(k.backBy)}`;
}

/** the later of two ISO times (either may be missing): when a card that landed as it is last reached him. */
export function laterOf(a: string | undefined, b: string | undefined): string | undefined {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}
