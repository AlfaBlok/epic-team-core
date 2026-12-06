import { sameQuestion } from "./duplicate.js";
import { citesRef, closeEnough, type MeaningCall } from "./sameMeaning.js";

/**
 * E948-S261 (the owner's chat 6 Dec ~02:00Z, request ch_ec6acf4c: "Cards missing, duplicate cards, non sensical cards. It's
 * a mess."): two runs raised the same question in the same minute (E983-A24 written twice 26 s apart, E983-A22 and E983-A23
 * 25 min apart on two rows of one spine). The word rule missed them (other words) and the meaning judge only rules once a
 * minute, so both reached his inbox before anyone folded them.
 *
 * Rule 18 of the ask gate, applied where every spine ask is read into his inbox (inbox/waiting.ts): a second ask joins the
 * first instead of becoming a second card.
 *
 *   older open ask ─┬─ same code ────────────────────────────────▶ joins it (the row waits on the first code)
 *                   ├─ same row, same question (words or meaning) ─▶ joins it
 *                   └─ same row, or written within the hour before it,
 *                      and the meaning judge has not ruled yet ────▶ waits for the ruling (JOIN_WAIT_MS at most), then
 *                                                                    joins it if the same, else reaches him
 *
 * A held ask never reaches him; its reason names the code it joins, so its writer (the Delivery Manager's held list)
 * folds it in. A line whose code is already answered on another line of the same row joins that answer too.
 */

/** how long a new ask waits for the meaning judge (it rules once a minute) before it reaches him unjudged. */
export const JOIN_WAIT_MS = 15 * 60_000;
/** an older ask on another row counts as "written minutes before" within this (E983-A22 and E983-A23 were 25 min apart). */
export const JOIN_NEAR_MS = 60 * 60_000;

export interface JoinAsk {
  code?: string | null;
  row?: string | null;
  question: string;
  /** state as the spine reads it. */
  state: string;
  /** `<rel>:<line>`, padded so file order sorts. */
  at: string;
  /** when its line was written (ms), from git blame; undefined = not committed yet (just written). */
  writtenAt?: number;
  /** the ask's other words (context, why, recommend): one that names the older code builds on it, never joins it. */
  more?: string;
}

export type Join = { code: string; why: "same-code" | "answered-code" | "same-row" | "pending"; releaseAt?: number };

const up = (s?: string | null) => (s ?? "").trim().toUpperCase();
/** the order two asks were written in: blame time, then file order (same commit). */
const before = (o: JoinAsk, a: JoinAsk, now: number) => {
  const to = o.writtenAt ?? now;
  const ta = a.writtenAt ?? now;
  return to !== ta ? to < ta : o.at < a.at;
};

/**
 * The ask `a` joins, if any. `all` is every ask of his in the spine tree (any state); `call` the meaning judge's ruling
 * on a pair (undefined while it waits). Same code compares file order only, so the card he answers is the line the
 * answer writer flips (the first open line of the code).
 */
export function joinOf(a: JoinAsk, all: JoinAsk[], call: (older: JoinAsk) => MeaningCall | undefined, now = Date.now()): Join | undefined {
  if (a.state !== "open") return undefined;
  const code = up(a.code);
  if (code) {
    const twin = all.find((o) => o !== a && up(o.code) === code && o.state === "open" && o.at < a.at);
    if (twin) return { code: twin.code!, why: "same-code" };
    // answered on its twin line of the same row: the twin was the card he answered
    const done = all.find((o) => o !== a && up(o.code) === code && o.state === "answered" && up(o.row) === up(a.row));
    if (done) return { code: done.code!, why: "answered-code" };
  }
  const older = all.filter((o) => o !== a && o.state === "open" && !!o.code && up(o.code) !== code && before(o, a, now) && !citesRef(`${a.question} ${a.more ?? ""}`, o.code));
  const sameRow = (o: JoinAsk) => !!a.row && up(o.row) === up(a.row);
  for (const o of older.filter(sameRow)) {
    if (sameQuestion(o.question, a.question) || (closeEnough(o.question, a.question) > 0 && call(o) === "same")) return { code: o.code!, why: "same-row" };
  }
  // the judge has not ruled on a close pair yet: a new ask waits for it rather than reaching him first
  const written = a.writtenAt ?? now;
  if (now - written >= JOIN_WAIT_MS) return undefined;
  const near = older.filter((o) => (sameRow(o) || written - (o.writtenAt ?? now) < JOIN_NEAR_MS) && closeEnough(o.question, a.question) > 0);
  const waiting = near.find((o) => call(o) === undefined);
  return waiting ? { code: waiting.code!, why: "pending", releaseAt: written + JOIN_WAIT_MS } : undefined;
}

/** the hold's words. */
export function joinProblem(j: Join): string {
  switch (j.why) {
    case "same-code":
      return `joins ${j.code}: a second line with the same code, still open: one question, one card. Keep one line of ${j.code} with the owner's words from both`;
    case "answered-code":
      return `joins ${j.code}: the owner already answered ${j.code} on another line: one question, one card. Drop this line or give it a new code if it asks something else`;
    case "same-row":
      return `joins ${j.code}: a second ask on the same row with the same question while ${j.code} is open: one question, one card. The row waits on ${j.code}; fold this one into it, then drop it`;
    case "pending":
      return `waits to join ${j.code}: written minutes after ${j.code} on a close question, held until the meaning check rules (a few minutes); the same question joins ${j.code}, another reaches the owner`;
  }
}
