import type { OwnerPriority } from "./inbox-types";
/**
 * one item of "done, waiting for your review" (server: review/review.ts). A card is a spine ledger row in
 * `review`; Approve / Relaunch / Snooze write that row (the server answers once the commit is pushed, or with the error).
 */
export type ReviewState = "pending_live" | "review" | "approved" | "relaunched" | "denied" | "merged" | "row_closed";

/** what Approve closes (the row) and what stays open in its epic. */
export interface ReviewCloses {
  row: string;
  epic: string;
  openRows: string[];
  openAsks: string[];
}

/** one Done-means line of a goal. */
export interface DoneMeansLine {
  id: string;
  text: string;
  met: boolean;
}
/** What the card closes: one step, a Done-means line, the whole goal, or the owner's standalone ask. */
export type ReviewTag = "step" | "line" | "goal" | "ask";
export interface ReviewStarted {
  ref: string;
  title: string;
  covers?: string;
  status: string;
  state: "live" | "running" | "parked" | "dropped" | "not found";
}
export interface ReviewSuggestion {
  title: string;
  why?: string;
  recommend: "start" | "park";
  /** the goal it goes to (switch On / Off), the owner's words it answers, and that goal's plain name. */
  target?: string;
  quote?: string;
  targetName?: string;
  /** the follow-up is a new goal a proposer persona drafted: on starts it, off parks it for good. */
  kind?: "new";
  /** other personas that proposed the same thing (one card names both). */
  also?: string[];
}
/** the persona that sent a card on its own, and where it lives. */
export interface CardFrom {
  name: string;
  url?: string;
  line?: string;
  runs?: string;
  /** its page in the console, its instructions file, where its findings are stored, who reads them. */
  page?: string;
  file?: string;
  stores?: string;
  readers?: string;
}
/** The goal a card sits in: its header in the feed. */
export interface ReviewGoal {
  key: string;
  code: string;
  title: string;
  repo: string;
  path: string;
  milestoneId?: string;
  milestoneTitle?: string;
  doneMeans: DoneMeansLine[];
  /** `holder` = who claimed the row, with its lease. */
  running: { ref: string; title: string; holder?: string; leaseUntil?: string }[];
  parked: { ref: string; title: string }[];
  inWork: { ref: string; title: string; iteration: number; words?: string; since?: string }[];
  selfClosed: { ref: string; title: string; why?: string; date?: string }[];
  openAsks: string[];
  standalone: boolean;
}

/** Q3: a goal the owner closed, with the open items it hides until he reopens it. */
export interface ClosedGoal {
  key: string;
  code: string;
  title: string;
  repo: string;
  path: string;
  milestoneId?: string;
  status: string;
  hidden: string[];
}

/** one live result of the card (its own URL first, then each other URL the same row reported). */
export interface ReviewLink {
  url: string;
  title: string;
  checkedAt?: string;
  liveStatus?: number;
  liveError?: string;
}

/** a long voice note of the owner's touched a card (a row in review, an open ask) and its owner has not acted yet. */
export interface NoteMark {
  kind: "stale" | "updated";
  ref: string;
  /** When he spoke, `YYYY-MM-DD HH:MMZ`. */
  at: string;
  quote: string;
  why: string;
  note: string;
  key: string;
}

export interface ReviewItem {
  id: string;
  title: string;
  /** Where the owner opens the result; the console checked it answers before the item reached review (L-34). */
  liveUrl: string;
  summary?: string;
  /** Row or epic code (e.g.). */
  ref?: string;
  milestoneId?: string;
  /** rank of its milestone (1 = top of the sidebar); the list comes sorted by it, newest first within one. */
  priority?: number;
  /** the owner's level from the Prioritizer, with the why quoting him (the list comes sorted by it first). */
  ownerPriority?: OwnerPriority;
  /**
   * E948-S244: the card sits with the other open cards on its topic (scripts/inbox_compact.py every six hours,
   * docs/inbox/compact.json): drawn beside them under one line linking the page that holds them all.
   */
  compact?: { id: string; topic: string; page?: string; size: number; at?: string };
  runId?: string;
  assignmentId?: string;
  commit?: string;
  state: ReviewState;
  checkedAt?: string;
  liveStatus?: number;
  liveError?: string;
  createdAt: string;
  /** when the card reached the owner's inbox (ISO, to the minute); a restamp never moves it. */
  inboxSince?: string;
  /** when it actually reached his inbox (after its check, after a snooze he set): the age on the card. */
  inboxAt?: string;
  /** first sight: when he first saw it in this stay in his inbox: the age on the card counts from it. */
  seenAt?: string;
  /** first sight: he has not seen it yet in this stay: the card reads "new" until his browser shows it. */
  unseen?: boolean;
  decidedAt?: string;
  feedback?: string;
  relaunchRunId?: string;
  relaunchError?: string;
  /** every live result of the row; one "Open live" each (absent from older servers: liveUrl alone). */
  links?: ReviewLink[];
  mergedInto?: string;
  /** the owner snoozed it: out of the list and every count until this UTC minute (YYYY-MM-DDTHH:MMZ); shown under Snoozed. */
  snoozedUntil?: string;
  /**
   * the row was in review before the list read the spine and never reached the owner as a card (` — backlog
   * since:` on its status cell): listed apart, folded and grouped by goal, never among the cards or in a count.
   */
  backlogSince?: string;
  /** its row says `done` but the owner never reviewed it: a card until he marks it. */
  doneUnreviewed?: boolean;
  /** state `row_closed`: its row was closed in the spine (root L-43); the row code and its status. */
  closedBy?: string;
  /** the checkout and spine file the row lives in, its status cell as written, and what Approve closes. */
  repo?: string;
  path?: string;
  status?: string;
  closes?: ReviewCloses;
  /** after a write, the commit that carries it. */
  sha?: string;
  /** its goal (listReviewGoals), Done-means line, what it closes, follow-ups, why it needs the owner, iteration. */
  goalKey?: string;
  line?: DoneMeansLine;
  tag?: ReviewTag;
  started?: ReviewStarted[];
  suggested?: ReviewSuggestion[];
  confirmWhy?: string;
  iteration?: number;
  /** Other open cards that complete the same Done-means line (all but the last read as a step). */
  lineWith?: string[];
  followupRows?: { ref: string; title: string; status: "ready" | "draft" | "waiting"; needs?: "mac" | "yes"; on?: string[] }[];
  /** `card` = on the owner's list; the rest stays with the agents (closes itself, needs evidence, card needs rewriting). */
  verdict?: ReviewVerdict;
  /** the card face (the approved mockup), read from the row's card file and its spines. */
  face?: CardFace;
  /** The card file in the repo, the repo on GitHub (owner/name). */
  cardPath?: string;
  github?: string;
  test?: boolean;
  /** a held post's card (its own words) instead of a spine row's. */
  kind?: "post";
  post?: PostCardInfo;
  /** after a post card's Schedule or New iteration: the social write (commit, wake, the fresh export). */
  social?: import("./types").SocialWriteResult;
  /** his long voice note touched it: shown as a band until its owner moves the row. */
  noteMark?: NoteMark;
  /** E948-S253: kept in his inbox while reworked or held by the gate (server review/kept.ts). */
  kept?: KeptMark;
  /** E948-S266: held by the gate past its 30-minute limit, so it reached him as it is (server review/kept.ts LANDED_NOTE). */
  landed?: { since: string; note: string };
  /** E948-S294: the card's ticket row, the one place that says if it is urgent (server tickets/ticketQueue.ts). */
  ticket?: ReviewTicket;
}

/**
 * E948-S294 (the owner asked for one place): the ticket row behind a review card. The server reads `urgency` once from
 * every old copy (title label, card file label, his words) and never lowers it while the ticket is open.
 */
export interface ReviewTicket {
  urgency: "urgent" | "normal";
  state: "received" | "working" | "answer_ready" | "snoozed" | "in_inbox" | "closed";
  deadlineAt?: string;
  attempts: number;
  rounds?: number;
  topic?: string;
}

/**
 * E948-S253: a card he was shown that is being updated (sent back to work) or checked again (held by the review gate):
 * its last version with buttons off and one line; `shown: false` is one quiet line only (no face, never the held card).
 */
export interface KeptMark {
  kind: "updating" | "checking";
  since: string;
  backBy: string;
  late: boolean;
  subject: string;
  shown: boolean;
  /** E948-S263: a quiet line of a held card that is urgent (it sits in Urgent) or asks him a choice (Decisions). */
  urgent?: boolean;
  decision?: boolean;
}

/** what a held post's card shows (server review/posts.ts). */
export interface PostCardInfo {
  tenantId: string;
  repo: string;
  id: string;
  kind?: string;
  platform?: string;
  community?: string;
  slot?: string;
  title?: string;
  text?: string;
  images: { id: string; url: string }[];
  revisedFor?: string;
  project: { name: string; url?: string };
  campaign: string;
  pageUrl: string;
  /** its slot has passed: Schedule gives it this next free slot (`YYYY-MM-DDTHH:MMZ`). */
  nextSlot?: string;
  thread?: { title: string; link?: string; numbers?: string };
}

/** a held post's card id (`post~<repo>~<post id>`; an empty repo = the world's social repo with that post). */
export const postCardId = (repo: string | undefined, postId: string) => `post~${repo ?? ""}~${postId}`;

export interface ReviewVerdict {
  kind: "card" | "closes-itself" | "needs-evidence" | "needs-rewriting" | "fails-qc" | "test";
  reason?: string;
  problems?: string[];
}

/** one line of "Where it sits in the tree". */
export interface TreeLine {
  mark: "done" | "progress" | "this" | "next";
  text: string;
  sub?: string;
}

/** what the card shows (server review/face.ts). */
export interface CardFace {
  /** E948-S172 the card's topic, its first line `About: …`. */
  about?: string;
  project: { name: string; url?: string };
  goal: { text: string; code: string };
  tasks: { done: number; total: number };
  title: string;
  taskGoal: string;
  delivered: { ok: boolean; text: string }[];
  /** E948-S180 `look`: one plain line under the link, what to look at there. */
  evidence: { url: string; label: string; look?: string };
  screenshot?: string;
  /** E948-S62 the quality check: his words beside the result point by point; the live screens (…/screenshot?width=390). */
  qc?: {
    checkedAt: string;
    pass: boolean;
    words: { said: string; where?: string; status: "met" | "declared" | "missed" | "elsewhere"; how?: string }[];
    visual: { pass: boolean; problems: string[]; summary?: string };
    shots: { width: number; path: string }[];
  };
  tree: TreeLine[];
  after?: string;
  next: ReviewSuggestion[];
  closesGoal: boolean;
  openInGoal: { ref: string; name?: string }[];
  from?: CardFrom;
  /** where it came from (his words with their date and a link, or who raised it and why): right under the title (vn_e751eeeb). */
  source?: string;
  /** the one decision asked of the owner, with the team's recommendation: the card ends with it, above the buttons. */
  decision?: string;
  /** notes he left in the page's own feedback box (typed or by voice), newest last: he sees they landed. */
  pageNotes?: CardPageNote[];
  /** E948-S69 a decision card's own buttons, `<label>: <what happens next>` (the card's `options:`). */
  options?: string[];
  /** the card's deadline (ISO UTC) and where it comes from: the card leads the whole inbox with its time left. */
  deadline?: { at: string; why?: string };
  /** something he was waiting on is ready: why he waits, where it is, the one link to open it. It leads his inbox. */
  ready?: { why: "ready" | "deadline" | "urgent" | "output" | "asked"; whyText: string; where: string; url: string };
  /** E948-S278 (vn_3b66bcc6, "We are keeping both into one single card"): every card folded into this one, kept whole. */
  merged?: MergedCard[];
  /** E948-S278 iteration 3 (vn_4d878ee8): this card was written new from these cards and supersedes them (server face.ts madeFrom). */
  madeFrom?: { ref: string; title: string; url?: string }[];
}

/** a card folded into another, shown whole inside it (server review/face.ts MergedCard). */
export interface MergedCard {
  ref: string;
  title: string;
  source?: string;
  delivered: { ok: boolean; text: string }[];
  evidence?: { url: string; label: string; look?: string };
  decision?: string;
}

/** a note left inside a page's own feedback box: date (YYYY-MM-DD), time (HH:MM UTC) when kept, his words, the page. */
export interface CardPageNote {
  date: string;
  time?: string;
  words: string;
  url?: string;
  step?: string;
  stuck?: boolean;
}

/** the card a closed press was on (Add a last thought, Add comment and Bring it back file to its row or ask). */
export interface ClosedCardRef {
  kind: "review" | "ask";
  repo: string;
  path: string;
  ref: string;
  title?: string;
  milestoneId?: string;
}

/** one line of Team home's Recently closed list. */
export interface ClosedCard extends ClosedCardRef {
  key: string;
  title: string;
  outcome: "approved" | "declined" | "changes" | "answered";
  answer?: string;
  at: string;
  responseId?: string;
  /** Comments he added since. */
  comments: number;
}

/** a card he sent back that is not back in review yet (server: review/sentBack.ts, GET /api/sent-back-cards). */
export interface SentBackCard {
  id: string;
  ref: string;
  repo: string;
  path: string;
  milestoneId?: string;
  title: string;
  /** a worker is on it · sent back and queued · the team closed it without bringing it back. */
  state: "in_progress" | "waiting" | "closed_by_team";
  iteration: number;
  /** his words when he sent it back. */
  words?: string;
  since?: string;
  worker?: { run: string; persona?: string; host?: string; startedAt?: string; leaseUntil?: string; live: boolean };
  why?: string;
  /** folded into this row, which is being worked on. */
  continuesIn?: string;
  /** waiting on a timed check until then. */
  checkAt?: string;
}

/** E948-S289: a request filed URGENT still on its way (GET /api/urgent/in-work), shown in Urgent until its result card is in. */
export interface UrgentInWork {
  repo: string;
  code: string;
  name: string;
  stage: "filed" | "in work" | "stuck" | "checking";
  stageText: string;
  worker?: string;
  /** E948-S313: the persona holding it when no run does. */
  who?: string;
  filedAt?: string;
  /** E948-S148: when THIS round was asked (his newest request or the reopen); "asked" shows it, never the first request. */
  askedAt?: string;
  lastStep?: { text: string; at: string };
  link?: string;
  /** the spine holding the row: his reply on a late card lands there. */
  spine?: string;
  /** when its result is due in his inbox (this round's ask + 20 min). */
  dueAt?: string;
  /** past dueAt with no result card: why it is late; the card takes his reply. */
  late?: { why: string };
}
