import type { IntakePoint } from "../tickets/librarian.js";
import type { RequestRow } from "./requests.js";
import { openRow } from "./unplaced.js";

/**
 * Every request of his goes through the Librarian (his yes on the blueprint status card, 14 Dec: "Yes: reopen
 * the Librarian until every request goes through it"). The Librarian was live from 12 Dec 17:36Z (blueprint step 5) but the desk only
 * had a prompt line asking it to call `ticket_queue.py rule`, and in two days it never did: 0 rulings. A rule in the prompt
 * alone was skipped, the same lesson as the unplaced check (desk/unplaced.ts).
 *
 * So the console hands each request over itself, in code, on the desk's own tick (no new timer):
 *   - a chat line, voice note or call question the desk answered and placed on an open row: one ruling, with the desk's
 *     placing as the reading (joins the row's ticket when that ticket was there before his words, else a new subject on it);
 *   - a note he leaves on a card (review/afterClose.ts): one ruling on that card's ticket.
 * The Librarian's own rules still win over the reading (one open ticket per requirement, a request already on an open
 * ticket joins it), and a request already ruled keeps its ruling, so handing it twice changes nothing.
 */

export type TicketLookup = (repo: string, code: string) => { id: string; filedAt: string; state: string } | undefined;

/** the one point the Librarian rules on for a request the desk placed; undefined while it sits on no open row. */
export function deskPoint(req: { request: string; at: string; words: string }, rows: RequestRow[], ticketOf: TicketLookup): IntakePoint | undefined {
  const row = rows.find(openRow);
  if (!row) return undefined;
  const t = ticketOf(row.repo, row.code);
  const before = !!t && t.state !== "closed" && Date.parse(t.filedAt) < Date.parse(req.at);
  return {
    request: req.request,
    words: req.words.slice(0, 1500),
    at: req.at,
    by: "him",
    repo: row.repo,
    code: row.code,
    ...(row.title ? { title: row.title } : {}),
    spine: row.path,
    reading: before
      ? { kind: "joins", target: t!.id, why: `the desk placed it on ${row.code}, open before his words` }
      : { kind: "new", why: `the desk filed ${row.code} for it` },
  };
}

/** the point for a note he left on a card: it lands on that card's ticket (a card he already closed: a new subject on it). */
export function cardNotePoint(n: { repo: string; ref: string; path: string; words: string; at: string; key: string }, ticketOf: TicketLookup): IntakePoint {
  const t = ticketOf(n.repo, n.ref);
  const open = !!t && t.state !== "closed";
  return {
    request: `note:${n.repo}/${n.ref}@${n.key}`,
    words: n.words.slice(0, 1500),
    at: n.at,
    by: "him",
    repo: n.repo,
    code: n.ref,
    spine: n.path,
    ...(t ? { onCard: t.id } : {}),
    reading: open ? { kind: "joins", target: t!.id, why: `his note on its card ${n.ref}` } : { kind: "new", why: `a note on ${n.ref}, a card he answered: a new subject` },
  };
}
