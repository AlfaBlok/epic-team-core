import type { Ticket } from "../tickets/ticketIndex.js";

/**
 * The tickets in motion, in front of the Team desk with every message of the owner's (his words, 7 Dec ~21:30Z: "if two
 * tickets are fundamentally the same, we should not open a new one. We should update the existing one and give guidance
 * to any worker on it ... When I am chatting with you, you should have total clarity over what are the tickets"). The
 * open tickets that moved lately and the ones closed in the last day, newest first, from the ticket index: the desk
 * reads his message against them before it files anything, so a same ask lands on its ticket, never on a new one.
 */
export const MOTION_MAX_CHARS = 1_600;
const OPEN_DAYS = 3;
const CLOSED_HOURS = 24;
const CLOSED = /^(done|dropped|superseded|cancel|closed|folded|moved|dismissed)/i;

const short = (s: string | null | undefined, n: number) => {
  const t = (s ?? "").replace(/\s+/g, " ").replace(/\s*Core: (reuses|changes)\b.*$/i, "").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const word = (status: string | null) => short((status ?? "").split(/[(—:]/)[0], 20) || "?";
const at = (t: Ticket) => Date.parse(t.last_moved ?? t.made ?? "") || 0;

export function ticketsInMotion(tickets: Ticket[], now = Date.now()): string {
  const open = tickets
    .filter((t) => !CLOSED.test((t.status ?? "").trim()) && now - at(t) <= OPEN_DAYS * 86_400_000)
    .sort((a, b) => Number(/urgent/i.test(b.title ?? "")) - Number(/urgent/i.test(a.title ?? "")) || at(b) - at(a));
  const closed = tickets.filter((t) => CLOSED.test((t.status ?? "").trim()) && now - at(t) <= CLOSED_HOURS * 3_600_000).sort((a, b) => at(b) - at(a));
  if (!open.length && !closed.length) return "";
  const line = (t: Ticket) => `${t.id} (${t.repo}) ${word(t.status)}: ${short(t.title, 70)}`;
  const head = [
    `Tickets in motion (the ticket index, ${open.length} open moved in ${OPEN_DAYS} days, ${closed.length} closed today). A point that asks the same as one of them goes onto it, never a new ticket: in work, its worker gets his words; in his review, it reopens as its next round; closed, a follow-up names it.`,
  ];
  const out: string[] = [...head];
  let used = head[0].length;
  const add = (l: string) => {
    if (used + l.length + 1 > MOTION_MAX_CHARS) return false;
    out.push(l);
    used += l.length + 1;
    return true;
  };
  for (const t of open) if (!add(`- ${line(t)}`)) break;
  if (closed.length && add("Closed today:")) for (const t of closed) if (!add(`- ${line(t)}`)) break;
  return out.join("\n");
}
