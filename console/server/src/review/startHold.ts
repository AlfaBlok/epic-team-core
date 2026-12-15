import { CLOSED_STATUS, PARKED_STATUS, REVIEW_STATUS, rowStateIn } from "./rows.js";

/**
 * The owner, 15 Dec, his yes on the 48 h audit, vn_63dc4fee: "I would green light to what you're asking for,
 * and then for all the subsequent things that we need to fix until this works ... dispatch the full-scale fix". The
 * audit found 30 of 204 worker runs in 48 h ended with no work left: the row was already done, in review,
 * parked, or claimed by a live run. Mostly the ticket queue's deadline retry on a row closed beside an open one, and
 * wakes dispatching a done or leased row. Every path that starts a worker (the console's work queue at launch and
 * again when its turn comes, a wake's child run, the desk's dispatch) asks this one gate first, so a seat goes to a build.
 *
 * Held: a row closed (done, superseded, folded, moved, cancelled), parked (draft, deferred, parked, dropped,
 * dismissed), in review (his card waits on him), waiting until a time still ahead (`monitoring (until …)`), or claimed
 * under a live lease by another run. A review row whose card
 * the review gate held back (needs evidence, rewriting, fails the quality check) is the one review start allowed: the
 * caller says so (`cardFix`). A row found in no spine is not held (its brief says what to do).
 */

export type StartHoldCode = "row_closed" | "row_parked" | "row_in_review" | "row_waits" | "row_leased";
export interface StartHold {
  code: StartHoldCode;
  row: string;
  status: string;
  message: string;
}

const FOLDED = /^(folded|merged|dropped|closed|dismissed)\b/i;
/** a row that waits until a time it names (`monitoring (until 2026-12-16T20:20Z: ...)`, the ticket queue's own timed wait). */
const TIMED_WAIT = /^(?:monitoring|waiting)\s*\(\s*until:?\s+(\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?Z?)?)/i;
/** a lease end as the claim writes it (`2026-12-15T21:37Z`) in ms. */
const mins = (s: string) => Date.parse(/T\d\d:\d\dZ$/.test(s) ? s.replace(/Z$/, ":00Z") : s);

/**
 * why row `ref` gets no new worker now, or undefined. `self`: run ids that are this start's own (its wake, the run
 * itself), whose claim never holds it. A live lease holds it, as `spines.py --claim` refuses a second claim (exit 3)
 * while the lease runs; `alive(id)` true (the holder's run still running) holds it past its lease too.
 */
export function startHoldOf(
  state: { status: string; claim?: { by: string; until: string }; path?: string } | undefined,
  ref: string,
  o: { now?: number; self?: (string | null | undefined)[]; alive?: (runId: string) => boolean | undefined; cardFix?: boolean } = {},
): StartHold | undefined {
  if (!state) return undefined;
  const s = state.status.trim();
  const where = state.path ? ` in ${state.path}` : "";
  const short = s.slice(0, 80);
  if (CLOSED_STATUS.test(s) || FOLDED.test(s))
    return { code: "row_closed", row: ref, status: s, message: `${ref} is closed${where} (${short}): no worker starts on it. A new request of his reopens it first; work still open belongs on its own row.` };
  if (PARKED_STATUS.test(s))
    return { code: "row_parked", row: ref, status: s, message: `${ref} is parked${where} (${short}): no worker starts on it until his word readies it.` };
  if (REVIEW_STATUS.test(s) && !o.cardFix)
    return {
      code: "row_in_review",
      row: ref,
      status: s,
      message: `${ref} is in review${where} (${short}): its card waits on him, so no worker starts on it. A card the review gate held back is fixed by its worker through the ticket queue; to start other work, set the row active with his words first.`,
    };
  const wait = TIMED_WAIT.exec(s)?.[1];
  const waitMs = wait ? Date.parse(wait.length === 10 ? `${wait}T00:00:00Z` : /Z$/.test(wait) ? wait : `${wait}Z`) : NaN;
  if (wait && Number.isFinite(waitMs) && waitMs > (o.now ?? Date.now()))
    return { code: "row_waits", row: ref, status: s, message: `${ref} waits until ${wait}${where} (${short}): its next step is not due, so no worker starts on it before then.` };
  const c = state.claim;
  if (c && !(o.self ?? []).includes(c.by)) {
    // the claim's own rule (claim.py exits 3 while the lease runs, whoever holds it), and a holder still running
    const known = o.alive?.(c.by) === true;
    const until = mins(c.until);
    const live = known || (Number.isFinite(until) && until > (o.now ?? Date.now()));
    if (live)
      return {
        code: "row_leased",
        row: ref,
        status: s,
        message: `${ref} is claimed${where}: ${c.by} holds it (lease until ${c.until}${known ? ", its run is still running" : ""}). No second worker starts on it.`,
      };
  }
  return undefined;
}

/** the gate read from the checkout `dir` (undefined dir or row: not held). */
export function rowStartHold(dir: string | undefined, ref: string, o: Parameters<typeof startHoldOf>[2] = {}): StartHold | undefined {
  if (!dir) return undefined;
  let state: ReturnType<typeof rowStateIn>;
  try {
    state = rowStateIn(dir, ref);
  } catch {
    return undefined;
  }
  return startHoldOf(state, ref, o);
}

/** a ticket-queue run that fixes a card the review gate held (its request id reads `<row>-cardfix-…`). */
export const CARD_FIX_KEY = "-cardfix-";
export const isCardFixRun = (r: { clientRequestId?: string | null }) => (r.clientRequestId ?? "").includes(CARD_FIX_KEY);
