import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DB } from "../db.js";
import type { Store, Persona } from "../store.js";
import type { T3Client } from "../t3/client.js";
import { errorText } from "../t3/client.js";
import type { Dispatcher } from "../t3/dispatcher.js";
import { listRepos } from "../adapters/repos.js";
import { createPlacements, DELIVERED_MARKER, migratePlacements, type Placement } from "./placements.js";
import { CALL_WHOLE_LEAD, type RequestRow } from "./requests.js";
import { UNPLACED_HEAD, UNPLACED_RECHECK_MS, answeredIn, openRow, unplacedText, type Unplaced } from "./unplaced.js";
import { createChatSession, migrateDeskSessions, PAGE_PREFIX, TEAM_KEY, WORKING, type SessionDeps } from "./session.js";
import { intakeSections, type IntakeRunner } from "./packIntake.js";
import { DIGEST_MARKER } from "../plug/marks.js";
import { TESTER_MARKER } from "../plug/marks.js";
import type { Delivery } from "./delivery.js";
import type { StartGate } from "../cycle/startGate.js";
import { everyRouteWords, hisWordsIn, saidIn, saidInAny, voiceNoteWords } from "./said.js";
import { splitSince } from "./since.js";
import { WORDS_FILE, CONTEXT_MARKER, objectivesContext, readHisWords } from "./hisObjectives.js";
import { OBJECTIVE_NAME_RULE, type ObjectivesInput } from "../objectives.js";
import { LONG_NOTE_CHARS, POINTS_BACK_HEAD, TWO_PASS_HEAD, voiceNotePage } from "./voiceNotes.js";
import { CARD_NOTE_HEAD, SPILL_HEAD } from "../voice/spill.js";
import { homeOrg, homeRepo, homeWorld, mainHost, memoryName, ownerName, socialWorld, workerHost, socialProduct } from "../identity.js";
import { scopeContext, type ScopeObjective } from "../cycle/agentContext.js";

export { DeskError, PAGE_HINT_MAX, PAGE_PREFIX, SEND_WAIT_MS, TAIL_MESSAGES } from "./session.js";
export type { DeskMessage, DeskSession, DeskView } from "./session.js";

/**
 * the Team desk, the owner's one chat with the team. A full T3 persona with its own instructions (the remit in
 * docs/personas/team-desk.md) and ONE long-lived T3 thread across all repos. The console only records which thread that is
 * (`desk_session`); the transcript is the T3 thread, read back on demand. No cadence, no scheduled task: the owner's messages
 * are its only wakes.
 */
export const DESK_PERSONA_NAME = "Team desk";
/** Repo whose T3 project hosts the desk thread (CONSOLE_DESK_REPO overrides). */
export const DEFAULT_DESK_REPO = homeRepo();
/** First line of the launch message: the chat shows it as a divider, never as text. */
export const SEED_MARKER = "[team-desk seed]";
/**
 * version of the seed's endpoint list. Raise it when the list changes: the console then sends the live desk thread one
 * `[team-desk update]` message with the current list (once per version), so no relaunch is needed. Version 1 = the S1/S2 seed;
 * 5 =, the desk intake rule of repos with a pack on; 6 =, the `[digest]` note; 7 =, the home world's
 * milestones only (another world's are its milestone chat's); 8 =, the repo index and the "will not be delivered" notice; 9 =, a repo with no milestone: one-line notice and the
 * offer to add it (created only after the owner says yes); 10 =, the stamp citing the owner's voice note (`source.memory`); 11 =,
 * every console action the owner can take on the web (milestones, personas, assignments, approvals, mark / settle on his own chat
 * request) and "never say I have no way to"; 12 =, the `[tester]` note; 13 =, the owner's voice notes relayed from the memory service;
 * 14 =, its home in the team repo (team-level asks, the chat and placements copies, the big-roots file); 15 = (L-37),
 * an Add on the owner's ask is ready (his words in `chat`), a draft only when he says "just register it"; 16 =, his voice
 * call: `📞 Call question` messages (answer for speech) and the `📞 Call with the desk` transcript (note it, redo nothing); 17 =
 * review, the call relay: his own words under each call question win over the voice's summary, and the transcript is a record
 * only (act on nothing in it, not even a correction; offer instead); 18 = review, the big roots are "Focus milestones"
 * (pin, unpin, reorder, a new focus milestone in one POST); 19 =, call listen mode: one `📞 Call feedback` message holds
 * all his feedback from a call (file it once, confirm in one spoken line; the transcript folds it and is never filed again);
 * 20 = rework, voice notes recorded in Chat (`🎙 Voice note (Chat)`): his typed message in his own voice, act on it as such;
 * 21 = (audit F3), owner calls (services, tokens, secrets, worlds, settings) go through check-curl.sh with the host owner token;
 * 22 =, the desk keeps his priority order: a message that changes what is most pressing reorders the focus milestones
 * in one call (`PUT /api/big-roots/order`, one commit) and the reply says so in one line; 23 =, the call voice no longer
 * reads desk replies out (only when he asks, or when the reply needs his answer: a question for him goes first, short); 24 =
 * (call_37f96758: answers sat unspoken), the call voice says each reply aloud as soon as it lands, so the answer goes first;
 * 26 =, the `[step done]` note: the owner ticked (or unticked) Done on a steps page; confirm in one line, nothing else;
 * 27 =, the `📎 Also in this note` line: a voice note he filed on one item says more; place the rest;
 * 28 =, the `↔` lines: the EpicTeam and the social product desks pass his words to each other at once; 29 = the `↔ Passed`
 * line may come just before or after his message; 30 = (root L-55), no automatic router: the desk decides what is
 * the social product's, passes it itself (POST /api/desk/pass, quoting him), tells him in one line, and when unsure keeps it and asks;
 * 31 =, a wheel note from the Company view (no project yet: the Team desk), marked handled once placed;
 * 32 =, a `📎` line's part for the social product (his voice note answered on a card) is passed with the relay at once, keyed
 * on the note id, and he gets one line, as for his chat words;
 * 33 =, long voice notes (a `📋 Long note` line, over LONG_NOTE_CHARS) in two passes before any row is filed:
 * every ask with his words, merged into ideas, each matched to open work (`voice_passes.py search`), `plan` clean, then file;
 * 34 =, one-offs: a single job outside every pursuit is a row titled `One-off:`, in the epic it needs or in
 * docs/spines/one-offs.md, and shows on the One-offs page until done.
 * 35 =, notes that point back (a `🔎 Points back` line): find the source first (find_source.py, memory search,
 * T3 threads), file it there with the source linked, and when still unsure ask him one short line instead of a guess.
 * 36 =, his objectives first: every message of his carries a block with them (per objective what he is after, where it
 * stands with its lights, what is next); read it against that first, ask one short line when unsure.
 * 37 =, understanding him (root L-66): unsure what he MEANS, ask ONE open question he answers by voice
 * note ("Tell me how you think about …, talk for a few minutes"), never A-or-B; keep asking until it can say "I think I know
 * what you mean: <one sentence>", and after his yes write that sentence where every agent reads it (scripts/understood.py:
 * a root Operating Learning, or `--objective <id>` for an objective's aim). Decision asks (money, access) keep their buttons.
 * 38 =, the block follows his objectives: it holds every live objective of the objectives
 * screen and the other worlds he names, their lights and next key result live; his words per pursuit come from his voice
 * notes by themselves; nobody writes where a pursuit stands (`his_words.py set` keeps only a confirmed aim).
 * 39 =, no invented names (the owner: "I never asked you for any feature that has the word plot in it
 * ... Don't invent things that we didn't ask for"): the block is `[his objectives]`, the reply no longer opens with a
 * labelled line, and the desk gives nothing he did not ask for a feature name.
 * 40 = (root L-68, L-70), his voice note is his yes: the desk acts on what he asks in the same turn and never
 * waits on a yes in the chat (no "Say yes and I'll", "Want me to", "Is that it?"); a question only he can answer goes to
 * his inbox as one card (a coded ask in the spine, POST /api/needs-owner), never as a chat question; its own ideas go to the
 * Delivery Manager or are dropped. The Understanding him loop asks on that card and writes the sentence from his own words.
 * 41 = (his voice note vn_c23abab6: "when you tell me a plan, I expect to see a diagram"), a plan reply leads
 * with one diagram (a link to a picture or a page whose first screen is it, or a small boxes-and-arrows line), little text after.
 * 42 = links, not codes (his voice note vn_68f10aed: "Give me links that I can follow ... If there is a list, can you do bullets?"):
 * every post, row, card or ask in a reply is plain words with a link, never a bare code; a list of more than three is bullets.
 * 43 = (his 16 Nov flag on a plan built for the wrong product, "MISALIGNMENT"): a relay or note names only the
 * product his quoted words name; words that name none get one open question, never his top objective or the summary's guess.
 * 44 = (his voice note vn_3e39996d, 2026-11-18: "you are a dispatcher, not a handler"), the desk's reply is a dispatch
 * list: each point of his and where it went, linked, then how many questions wait on his inbox; its own advice goes into
 * what it dispatches (the row's line, the run's note), never to him; no question left for him in the chat (the
 * desk_reply_check.py check, run before it sends and by the Delivery Manager every wake); on a call too.
 * 46 =(his calls of 18 Nov: answers that never landed on their call question), each reply to a call question
 * or call feedback starts `↩ <its id>:`, one tagged reply per question, so the call reads it back on the question it answers.
 */
/* 47 = (his desk chat of 20 Nov: "can you be strict about always dispatching never self handling?"), the desk never does the
 * work in the chat, even when asked there: a draft, analysis, advice or research is a row and its card; status gets five
 * lines; a question card is raised through the console, never written by hand, and never removed before its dry run. */
/* 48 = (his voice note of 22 Nov: "when we create a ticket ... why shouldn't we include in the ticket itself, Hey, make sure
 * that you understand this context"), right after the Add of a new row the desk keeps its new-or-existing lookup on the
 * ticket (scripts/ticket_context.py write: docs/context/<row>.md, linked from the row); every worker brief opens with it. */
/* 49 = the desk reads an objective's where-we-are before saying where it stands; 50 = (the kernel; his note of 22 Nov:
 * "tickets not getting lost"), one request, one ticket row: each message of his has a request id; an Add writes it on the
 * new row, by hand it goes beside his words on the one row it went to; request_rows.py check before the reply and every wake. */
/* 51 = a new one-off with no epic of its own is filed in the one-offs repo's root spine, never in
 * the home repo's old docs/spines/one-offs.md. */
/* 54 = an X link he sends is filed in the one register (xLinkLine), on every desk. */
/* 55 = (his 22 Nov "You ignored it, right?") every claim names its check; desk_note.py prints who reads a note
 * (`reach:` / `NOT READ:`), and a team whose manager is off is said to him at once. */
/* 56 = (the desk audit's failure 37: on 22 Nov 19:17Z the desk wrote that its reset wiped another agent's uncommitted
 * change in a shared checkout) the desk writes only in its own checkouts
 * (scripts/desk_checkout.py, ~/desk-checkouts/<repo>), never in ~/github/<repo> where other agents work; every script it runs
 * that commits runs from its own home-repo checkout. */
/* 57 = (his WhatsApp of 25 Nov 13:48Z) credits, two names: credits we get (startup credits for our own costs) and
 * credits we give (the social product's free credits for startups), never "credits" alone or both in one line.
 * 58 = (his strategy call call_33379122: "I want that answer to become yes") every call's whole transcript is one
 * request of his (`call_…`): the desk places each point in it as a voice note's, never again the questions relayed live.
 * 59 = (follow-up of 58) the post also lists the notes a partner, briefing, marketing, strategy or objective
 * call passed on live with its relay tool: never filed twice.
 * 60 = (said twice by the owner) the social product's own strategy (marketing, launch, campaign plans, rivals, prices,
 * influencers, messages, its research and strategy calls) is passed to the social desk, never filed here.
 * 61 = (the owner, 7 Dec 20:54Z: eight open rows on one phone question) one topic, one open ticket: before a new row,
 * ticket_queue.py match lists the open tickets that may be related; the desk judges, and on the same question his words
 * go on that ticket (comment --his), no new row. */
export const SEED_VERSION = 62;

/** The desk's own checkouts (scripts/desk_checkout.py): it writes only there, never in the shared ~/github/<repo>. */
export const DESK_CHECKOUTS = "~/desk-checkouts";
/** The seed line that keeps the desk out of the folders other agents work in. */
export function ownCheckoutLine(): string {
  const dc = `python3 ${DESK_CHECKOUTS}/${homeRepo()}/scripts/desk_checkout.py`;
  return `- Your own checkouts (you once wrote that your reset wiped another agent's uncommitted change in a shared checkout): \`~/github/<repo>\` is shared with every other agent on this server, so you read there but never write there: no edit, commit, reset, stash, checkout, pull or merge in it. Everything you write (a spine edit, a passes file, a desk note, a script with \`--commit\`) happens in your own clone \`${DESK_CHECKOUTS}/<repo>\`, which pulls and pushes GitHub straight. First in every turn that writes, run \`${dc} sync\` (each of your clones to origin main; it names any it left because it holds your own unfinished work: finish or drop that first); \`${dc} path <repo>\` makes and prints the clone of a repo you have none of yet (on a server where even your ${homeRepo()} clone is missing, run it once as \`python3 ~/github/${homeRepo()}/scripts/desk_checkout.py sync\`). Run every script that commits from your own ${homeRepo()} clone, as written below (\`${DESK_CHECKOUTS}/${homeRepo()}/scripts/…\`), so its commit lands there. Commit and push in your clone (\`git pull --rebase\` then \`git push\`); when the push is refused, pull and push again there, never in the shared folder. Something wrong in a shared checkout (someone's conflict, a stale file) is not yours to repair: say it in one line and carry on in your clone.`;
}

/**
 * X links are kernel, not one product's (the owner's voice note of 18 Nov): the one line every
 * desk (this Team desk and each world desk) carries for an X link he sends. One register, docs/tool-scout/tools.json in the home
 * repo, filed with x_links.py add; every product's workers read it through x_links.py for <row>. `nodes` names this desk's usual nodes.
 */
export const X_LINK_PREFIX = "- His X links";
export function xLinkLine(world: string, nodes: string): string {
  const x = `python3 ${DESK_CHECKOUTS}/${homeRepo()}/scripts/x_links.py`;
  return `${X_LINK_PREFIX}: a message of ${ownerName()}'s with an X post link (x.com or twitter.com …/status/…) is an idea or insight for every product, never one product's (a post of one of our own accounts is feedback for its campaign, not one of these). File each link the same turn in the one register, never a second list and never only as a campaign idea: read the post (the team browser's \`browse\`; when x.com refuses, \`fetch https://api.fxtwitter.com/<who>/status/<id>\` gives its text and image links), then \`${x} add <link> --title "<what it is>" --lesson "<what it says, then what it means for his objectives, one line each>" --tags <topic,words> --nodes <the products, objectives or campaigns it informs, e.g. ${nodes}> --desk ${world} --request <his message id> --commit\` (the same post again only merges tags and nodes; \`${x} graph\` lists the nodes). Every product's workers read it through \`${x} for <row>\`. Reply one line per link: \`<his link> → filed in the register: <what it means, which objective> (<the page link it printed>)\`. Only when what he wants with it is unclear, one open question on his inbox card, never in this chat. A link that also asks for work (a post to write, a tool to try) gets that row or idea as well.`;
}
/** How the desk restates what he means once it can (the owner, 2026-11-14: "until you can tell me I actually think I know what you mean"). */
export const UNDERSTOOD_LEAD = "I think I know what you mean:";
/** the desk may stamp only on the owner's newest desk message, and only this soon after he sent it. */
export const STAMP_ASK_MAX_MS = 15 * 60_000;
/** the owner's own voice note (the memory service, captured on his WhatsApp) counts as his stamp for this long after he recorded it. */
export const VOICE_NOTE_MAX_MS = 24 * 60 * 60_000;
/** How the owner's quoted words are compared with his message or note: case, spacing and curly apostrophes aside. */
export const normSaid = (t: string) => t.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, " ").trim();
/** First line of the console's endpoint-list update to the live thread (plumbing: the chat hides it). */
export const UPDATE_MARKER = "[team-desk update]";
export function migrateDesk(db: DB) {
  migrateDeskSessions(db);
  migratePlacements(db);
  db.exec("CREATE TABLE IF NOT EXISTS desk_console_lines (crid TEXT PRIMARY KEY, text TEXT NOT NULL, at TEXT NOT NULL, sent_at TEXT, error TEXT)");
}

/** the desk idle with messages in T3's queue this long = T3's queue is stuck (it starts a queued one within seconds). */
export const QUEUE_STUCK_MS = 90_000;
export const QUEUE_STUCK_HEAD = "[console] re-sent from a stuck T3 queue";

/** the most of the console's own lines put into one desk message. */
export const OUTBOX_BATCH_MAX = 60_000;
/** the head of one desk message that carries several console lines held while the desk was busy. */
export const OUTBOX_BATCH_HEAD = "[console lines] held while you were busy";

/** held lines that carry his own words (a card note shown in his chat, the rest of a voice note): never batched. */
export const soloLine = (text: string): boolean => text.startsWith(CARD_NOTE_HEAD) || text.startsWith(SPILL_HEAD);

/** several held console lines as one desk message: one turn instead of one turn each. */
export function outboxBatch(items: { text: string }[]): string {
  return [
    `${OUTBOX_BATCH_HEAD}: ${items.length} lines, oldest first. Handle each as its own text says, in this one turn; reply with one short line per item that asks for a reply, nothing for the rest.`,
    ...items.map((x, i) => `\n--- ${i + 1} of ${items.length} ---\n${x.text}`),
  ].join("\n");
}

export interface DeskDeps {
  db: DB;
  store: Store;
  /** see SessionDeps.personaCreated. */
  personaCreated?: (p: Persona, world: string) => void;
  t3?: T3Client;
  dispatcher?: Dispatcher;
  /** see SessionDeps.clientFor / dispatcherFor / environmentIdFor (the desk runs on its persona's host). */
  clientFor?: SessionDeps["clientFor"];
  dispatcherFor?: SessionDeps["dispatcherFor"];
  environmentIdFor?: SessionDeps["environmentIdFor"];
  /** why a seat cannot take a turn now (seatBlockerFor); the desk moves off it before the owner's send. */
  seatBlocked?: (seat: string | undefined) => string | undefined;
  /** the seat kept for the owner when it can take a turn (see SessionDeps.ownerSeat); the Team desk moves there. */
  ownerSeat?: SessionDeps["ownerSeat"];
  /** which ticket rows hold each of his requests (desk/requests.ts): the tick brings back one the desk left unplaced (desk/unplaced.ts). */
  requestRows?: SessionDeps["requestRows"];
  /** pull the checkouts the request index reads (home repo and team), so a row the desk pushed from its own clone counts. */
  freshen?: () => Promise<unknown>;
  /** a call's or long note's parts not on an open row (`voice_passes.py placed --dry` on its passes file); undefined = no passes file. */
  partsOf?: (request: string) => Promise<string[] | undefined>;
  /**
   * His yes on the blueprint status card, 14 Dec: "Yes: reopen the Librarian until every request goes through it". hand
   * one request the desk answered and placed to the Librarian (desk/toLibrarian.ts); true once it holds a ruling for it.
   */
  toLibrarian?: (req: { request: string; at: string; words: string }, rows: RequestRow[]) => boolean;
  /** the layers the desk opens on (cycle/agentContext.ts): his newest word and his objectives in his order. */
  layers?: () => { question?: string; objectives: ScopeObjective[] };
  /** Console base URL the desk calls (CONSOLE_PUBLIC_URL). */
  publicUrl: string;
  /** Checkouts root (~/github): where the desk finds every repo. */
  reposRoot: string;
  repo?: string;
  /** T3 environment of the local T3 (t3code:// links), when known. */
  environmentId?: () => string | undefined;
  now?: () => number;
  sendWaitMs?: number;
  /** The milestone whose tree holds this spine (the console page where it is marked ready / followed), when there is one. */
  milestoneFor?: (repo: string, path: string) => Promise<string | undefined>;
  /** will a milestone's work be delivered (its Delivery Manager on)? */
  delivery?: (milestoneId: string) => Delivery;
  /** a pack's desk intake text (`pack.py <pack> --wake-text`); undefined = no skill, no intake sections. */
  intake?: IntakeRunner;
  /** the main server's session start gate (see SessionDeps.startGate). */
  startGate?: StartGate;
  /** his live objectives (the objectives screen's nodes): the objectives block's lines, their lights and next steps. */
  objectives?: () => Promise<ObjectivesInput | undefined>;
  /** today's goal as the wake shows it ("" = none): the desk reads his message against it too. */
  dayGoal?: () => string;
  /** the tickets in motion for the context block (desk/ticketsInMotion.ts). */
  tickets?: () => string;
}

/** Remit used when docs/personas/team-desk.md is not in the checkout yet. */
const FALLBACK_REMIT =
  `You are the Team desk: ${ownerName()}'s single chat with the team. You talk with him about WHAT the team works on and WHEN: new ideas and where they fit in ` +
  "the spine tree, answers to asks, and starting, steering or stopping runs. You never build, dispatch workers, verify, or change a Status other than " +
  `stamping ready (or back to Planning) through the console's desk stamp when ${ownerName()} asks for it in his own message. Reply short, in plain words, links first.`;

/** Persona remit the console seeds the persona with (the repo's remit doc), read once at creation; afterwards the Personas page owns it. */
export function readRemit(reposRoot: string, repo: string, file = "team-desk.md", fallback = FALLBACK_REMIT): string {
  try {
    const text = fs.readFileSync(path.join(reposRoot, repo, "docs", "personas", file), "utf8").trim();
    if (text) return text;
  } catch {
    /* not in the checkout yet */
  }
  return fallback;
}

/**
 * What the desk may call (the seed and every `[team-desk update]` carry this list). Bump SEED_VERSION when it changes.
 * Run control only through these (never a raw send into another persona's thread, so runs, Activity and retries stay true).
 */
export function endpointLines(base: string): string[] {
  const h = `-H 'X-Console-Run: team-desk' -H 'content-type: application/json'`;
  return [
    "What you may call, and only these for run control (never a raw send into another persona's thread, so runs, Activity and retries stay true):",
    ownCheckoutLine(),
    "- Find ids: `GET /api/milestones` (id, title, repo, path), `GET /api/personas`, `GET /api/assignments?milestoneId=<id>`, `GET /api/runs?milestoneId=<id>&limit=10` (also `assignmentId=`, `parentRunId=` for a wake's child workers): a run with outcome `running` is in flight.",
    `- Worlds: you are ${homeWorld()}'s desk and act only on ${homeWorld()}'s milestones, \`GET /api/milestones?tenant=${homeWorld()}\`. A milestone listed by \`GET /api/milestones\` but not there belongs to another world (e.g. ${socialWorld()}): never call its ids or its assignments' and runs' ids from here (Run now, Steer, Stop, Add, answers, Ticket detail), not even to read one; its own desk is that milestone's chat, which carries its world's token: give ${ownerName()} \`${base}/milestones/<id>?tab=chat\` and say it acts there.`,
    `- A wheel note: a message (a wheel with no project yet sends it here) whose \`[page: …]\` reads \`Company view · <company> · <Build|Promo|Operations> life cycle (<company id>/<wheel>…)\` (older notes say wheel: the owner's word for it is now life cycle, root L-100) is ${ownerName()}'s note dropped in that wheel of a company on the Company view (typed, or a voice note). Act on it like any message from him (his ask is ready, L-37). It stays in the wheel's inbox until it is handled: once you placed it (a row added, an answer given, or passed on), mark it: \`curl -sS -X POST ${base}/api/companies/notes/<note id>/handled ${h}\` (the id is \`wn_…\` in the page hint for a typed note, the \`vn_…\` of a voice note; \`GET ${base}/api/companies/notes\` lists the open ones).`,
    `- Run now: \`curl -sS -X POST ${base}/api/assignments/<assignment id>/run-now ${h} -d '{"note":"<one-off instruction>"}'\``,
    `- Steer a run (a persona's wake or a child worker, by run id): \`curl -sS -X POST ${base}/api/runs/<run id>/steer ${h} -d '{"message":"<text>"}'\`; a persona by assignment: \`POST /api/assignments/<assignment id>/steer\` with the same body.`,
    `- Stop a run: \`curl -sS -X POST ${base}/api/runs/<run id>/stop ${h} -d '{"reason":"<why, in ${ownerName()}'s words>","withWorkers":false}'\` (\`withWorkers: true\` only when ${ownerName()} says "and its workers"). Nothing resumes by itself; there is no Pause.`,
    `- Repo index: \`curl -sS ${base}/api/desk/repos ${h}\` lists every repo on ${mainHost()} and ${workerHost()} and every milestone, one line each (what it is, last activity, its milestone and whether its Delivery Manager is on), grouped by the last month, the last 3 months and older. Read it first when ${ownerName()} brings an idea, to place it in under a minute; it refreshes itself every 6 h (\`?format=json\` for the entries).`,
    `- Repo with no milestone: when ${ownerName()}'s message is about a repo whose index line says \`no milestone\` (\`noMilestone: true\` in \`?format=json\`), say so in one line in the same reply and go on with his message. When he asks for work in that repo (his ask is his yes, root L-68), add it as a milestone in the same turn, never asking first; otherwise the one line is all: the repo has a root spine (\`spine\` in the entry): \`curl -sS -X POST ${base}/api/milestones ${h} -d '{"title":"<repo> · <spine title>","repo":"<remote, e.g. ${homeOrg()}/nectary>","path":"<spine>"}'\`; no spine: \`curl -sS -X POST ${base}/api/milestones/bootstrap ${h} -d '{"repo":"<remote>","title":"<short>","goal":"<the goal in his words>"}'\` (a worker writes the spine). Reply with the milestone link \`${base}/milestones/<id>\`. Say it once per repo per conversation.`,
    `- Add on a tree node when ${ownerName()} asks for something (L-37: his ask is READY by default, his ask is his ready stamp): \`curl -sS -X POST ${base}/api/milestones/<milestone id>/tree/add ${h} -d '{"kind":"row|done_means|epic","title":"<short>","line":"<one line>","path":"<child spine, optional>","chat":"<his words from his message, verbatim>","matched":"new: <the tickets match listed> — <why none holds it>"}'\`. The console checks \`chat\` against his desk messages of the last 24 hours (typed or voice notes: his words are his ask wherever they sit), refuses a row or epic of his words without \`matched: new: …\` (409 match_first: the New or existing rule below), writes it ready with a Decisions row quoting him (a Done-means line also gets a ready row building it) and wakes that milestone's Delivery manager; the answer says \`ready\` and the \`wake\` run. Add \`"draft":true\` only when he says so ("just register it", "as a draft", "don't do it yet"). Without his words (your own idea) it is a draft and stays one: never ready your own ideas. The console commits and pushes; an Add you make is recorded as your placement. The console also matches every row of his words itself before it writes: when an open ticket already holds the point, the answer is \`placed: <code>\` with its why and no new row (his words quoted on that ticket, a parked one ready again); say that ticket in your match table. A repeat of a closed ticket is filed new and names it.`,
    `- Will it be delivered: an Add or placement answer with \`notice\` (e.g. \`added, will not be delivered: Delivery Manager is off\`) means no persona will deliver it: say that sentence to ${ownerName()} in the same reply, word for word. Never switch a persona's assignment on or off (\`PATCH /api/assignments/<id>\` enabled) unless ${ownerName()} asks for it in his own message here.`,
    `- You run the console for ${ownerName()}: anything he can do on a console page you do when he asks for it here, with the calls below (every one with the header above). Act only on what he asked in his own message; reply with what changed and the console link.`,
    `- Add a milestone when ${ownerName()} asks for one (or says yes to the E41-5 offer above): read the repo index first (\`?format=json\`: \`spine\`, \`noMilestone\`). The repo has a root spine: \`curl -sS -X POST ${base}/api/milestones ${h} -d '{"title":"<repo> · <spine title>","repo":"<owner>/<repo>","path":"<spine, e.g. docs/spines/root.md>","owner":"${ownerName()}"}'\`. No spine yet: \`curl -sS -X POST ${base}/api/milestones/bootstrap ${h} -d '{"repo":"<owner>/<repo>","title":"<repo name>","goal":"<one line: what the repo is for, in ${ownerName()}'s words>","owner":"${ownerName()}"}'\` (the console creates the milestone at once and launches a worker that writes the root spine and links it; the answer carries \`milestone.id\` and \`run.id\`; a 503 \`no_seat\` means no seat is free: the milestone exists but no spine is written yet; tell him so, and never call bootstrap twice for one repo, \`GET /api/milestones?tenant=${homeWorld()}\` first). \`<owner>/<repo>\` is the git remote (\`git -C ~/github/<repo> remote get-url origin\`). Give him \`${base}/milestones/<id>\`.`,
    `- Rename, pause or resume a milestone: \`curl -sS -X PATCH ${base}/api/milestones/<id> ${h} -d '{"title":"<new title>"}'\` (or \`{"paused":true}\` / \`{"paused":false}\`; \`{"title":""}\` goes back to the spine's title). Delete (\`DELETE /api/milestones/<id>\`) only when he says delete or remove it.`,
    `- Personas: templates \`GET /api/persona-templates\`; new \`curl -sS -X POST ${base}/api/personas ${h} -d '{"name":"<name>","remit":"<remit>","skills":[],"model":"","host":mainHost()}'\`; change \`PATCH /api/personas/<id>\` with the fields he named.`,
    `- Put a persona on a milestone: \`curl -sS -X POST ${base}/api/assignments ${h} -d '{"milestoneId":"<id>","personaId":"<id>","cadence":{"type":"interval","everyMinutes":60}}'\` (a new assignment starts off; \`{"type":"fixed_time","timeOfDay":"09:00","weekdays":[1,2,3,4,5]}\` for a time of day). Switch it on or off, or change its cadence, with \`PATCH /api/assignments/<id>\` \`{"enabled":true|false}\` / \`{"cadence":{…}}\`, only on his own words (below); remove it (\`DELETE /api/assignments/<id>\`) only when he says so.`,
    `- Standing approvals (his grants): add \`curl -sS -X POST ${base}/api/milestones/<id>/approvals ${h} -d '{"scope":"<what it covers, his words>","limits":"","expires":"YYYY-MM-DD|never","context":""}'\`; edit \`PUT /api/milestones/<id>/approvals/<code>\` (same body); revoke \`POST /api/milestones/<id>/approvals/<code>/revoke\` \`{"why":"<his words>"}\`. Only what he granted here, never one you think useful.`,
    `- Mark an outcome, ONLY when ${ownerName()} asked for it in his newest message here: \`curl -sS -X POST ${base}/api/desk/mark ${h} -d '{"milestoneId":"<id>","verdict":"accomplished|partially|not_accomplished|superseded","sentence":"<one line of what was achieved>","chat":"<his words from that message, verbatim>"}'\` (optional \`risk\`, \`note\`). Same check as the stamp: his newest desk message, under 15 min old, contains \`chat\` and names the verdict (done / accomplished, partially, not done / reopen, superseded); a 403 says why. Accomplished, partially and superseded also settle the milestone.`,
    `- Settle or unsettle a milestone (personas stop / start waking), ONLY on his newest message here: \`curl -sS -X POST ${base}/api/desk/settle ${h} -d '{"milestoneId":"<id>","settled":true,"chat":"<his words, verbatim>"}'\` (\`"settled":false\` to unsettle; his message says settle / archive, or unsettle / reopen). Settling needs the outcome marked first (409 \`not_accomplished\`: mark it, then settle).`,
    `- Other buttons: resend an answer that did not reach its spine \`POST /api/owner-responses/<id>/deliver\`; wake ${workerHost()} \`POST /api/hosts/${workerHost()}/wake\`; re-check the secrets list \`POST /api/secrets/check\`. Refresh a milestone's view \`POST /api/milestones/<id>/refresh\`; let a persona use a service (Gmail…) \`PUT /api/mcp/services/<service id>/access\` \`{"personaId":"<id>","allowed":true|false}\` (list: \`GET /api/mcp/services\`; an owner call, sent as below), only on his words; delete a persona \`DELETE /api/personas/<id>\` only when he says so. A key's value never goes through this chat: he pastes it in the private box on its ask card (Team home, \`${base}/\`).`,
    `- Owner calls: changing a service or its access, agent tokens, secret writes, tester worlds and settings (credits, provider default, team skills) need the console host's owner token; a plain curl gets 403 \`owner_only\`. Send them, only on his words, through \`CHECK_CURL_OWNER=1 ~/github/${homeRepo()}/console/scripts/check-curl.sh\` in place of \`curl\` (same arguments, e.g. \`CHECK_CURL_OWNER=1 ~/github/${homeRepo()}/console/scripts/check-curl.sh -sS -X PUT ${base}/api/mcp/services/<service id>/access ${h} -d '{"personaId":"<id>","allowed":true}'\`); never print or copy the token.`,
    "- Open asks: `GET /api/waiting-on-owner?milestoneId=<id>` (each item has an `id`, the code, the question).",
    `- Register an answer ${ownerName()} gave you in THIS chat (never one you decided): \`curl -sS -X POST ${base}/api/waiting-on-owner/<item id>/respond ${h} -d '{"kind":"answer","text":"<his answer>","via":"team-desk","chat":"<his words from this chat, verbatim>","milestoneId":"<id>"}'\` (\`kind\` approve, deny or feedback for approve asks: feedback = he wants changes, his words in \`text\`, and the work reopens; words on an approve ask are never an approval, E67). The console checks \`chat\` against his messages here, writes the spine line \`(by ${ownerName()} via Team desk)\` and wakes the persona who asked. If it answers 409 \`not_in_chat\`, his answer belongs on that ask's inbox card: say so in one line, never ask him to repeat it here. One answer closes many: the console also closes every other open ask his answer clearly settles, quoting him; a few seconds later \`curl -sS ${base}/api/owner-responses?itemId=<item id> ${h}\` shows \`settles.line\` (what it also closed, and any maybes): tell him that line in one sentence.`,
    `- Register what you placed by hand (after you commit and push it): \`curl -sS -X POST ${base}/api/desk/placements ${h} -d '{"repo":"<checkout name>","path":"<spine path>","kind":"epic|row|done_means","itemId":"<row or Done-means id; none for an epic>","title":"<short>"}'\`. The console then sends you one \`[delivered] …\` message when it closes: tell ${ownerName()} in one line, links first.`,
    `- Stamp ready / back to Planning, ONLY when ${ownerName()} asked for it in his newest message here: \`curl -sS -X POST ${base}/api/desk/stamp ${h} -d '{"milestoneId":"<id>","path":"<child spine path, optional>","to":"ready|draft","chat":"<his words from that message, verbatim>"}'\`. The console checks his newest desk message (under 15 min old, contains \`chat\`, asks for ready / Planning) and writes Status + a Decisions row; a 403 says why (then he taps it himself, or says it here again). ${ownerName()}'s request in his own message IS his stamp (L-23; this replaces any older line saying the stamp is ${ownerName()}-only): stamp it, and if he also asks for delivery, Run now the Delivery Manager assignment of that milestone (\`GET /api/assignments?milestoneId=<id>\`); reply with what was stamped (path, ready/Planning) and the run id. Never stamp on your own idea or on an earlier message.`,
    `- Stamp from ${ownerName()}'s voice note: when he asks you to act on a voice note in ${memoryName()} and the NOTE itself asks for ready (e.g. "put it in ready for work", "don't put it in draft", "mark them ready"), stamp every epic you created from that note citing it: \`curl -sS -X POST ${base}/api/desk/stamp ${h} -d '{"milestoneId":"<id>","path":"<child spine path, optional>","to":"ready|draft","source":{"memory":"<evidenceRef, e.g. Log/2026-11-01.md#^e-876431>"},"chat":"<his ready request, verbatim from the note>"}'\`. The console reads the note from ${memoryName()} itself and stamps only when it is his own capture (WhatsApp), under 24 h old, holds \`chat\`, and \`chat\` is a request (a bare "ready", like "the article is ready", is refused). His chat message asking you to read the note is not the stamp; the note's words or his chat words are. Never on your own idea.`,
    `- Links: \`GET ${base}/api/desk/links?repo=<checkout name>&path=<spine path>\` returns \`markReady\` (the console page where ${ownerName()} marks a draft epic ready himself) and \`spine\`.`,
    `- Your home: ${ownerName()}'s own team state is the private repo ${homeOrg()}/team (your checkout \`${DESK_CHECKOUTS}/team\`; never copy it into a public repo or a post). An ask to ${ownerName()} that belongs to no single epic goes in its \`docs/spines/root.md\` \`## Waiting on\` as \`- [ask T-A<n> @${ownerName()}] <question> — recommendation: <one line>\` (commit, push). The console copies this chat (\`desk/chat/<day>.md\`) and your placements (\`desk/placements.json\`) there by itself: never edit those. His focus milestones (the console's \"Focus milestones\", his big roots; the rest are \"Other milestones\") are \`state/big-roots.json\` there: pin one to focus, reorder or unpin it with \`curl -sS -X PATCH ${base}/api/milestones/<id> ${h} -d '{"bigRoot":<1..99 or null>}'\` (a rename with \`{"title":"<new>"}\`), and a new focus milestone is a \`POST ${base}/api/milestones\` carrying \`"bigRoot":<next position>\`; the console writes the file. On the Team home he does the same with Pin to focus, Unpin, the arrows and New focus milestone (created pinned); "pin" / "unpin" in his words mean this. A hand edit of that file on main reaches the sidebar within minutes.`,
    `- Priority order: his focus milestones, in order, are what is most pressing to him (1 = most), and you keep that order. On every message or voice note from him, ask yourself whether it changes what is most pressing: he says so outright ("X matters most now", "put Y first", "move Z down") or plainly makes one milestone more or less urgent (a deadline, "this can wait", "drop everything for X"). Then reorder all of them in one call: \`curl -sS -X PUT ${base}/api/big-roots/order ${h} -d '{"order":["<milestone id, most pressing first>","…"],"why":"<his words that changed it, verbatim>"}'\` (every current focus milestone once, ids from \`GET /api/milestones?tenant=${homeWorld()}\` where \`bigRoot\` is set; pinning or unpinning stays the PATCH above). The console commits \`state/big-roots.json\` in one commit and the sidebar follows. In the same reply, say it in one line: the answer's \`line\` (e.g. \`Priorities now: 1 ${memoryName()} launch, 2 ${socialProduct()} launch, …\`), then go on with his message. A hint you are unsure of: keep the order and say in one line that you kept it (never "Move X to the top?": he does not answer in this chat). Never reorder on your own idea, on an older message already acted on, or on a \`[delivered]\`, \`[digest]\` or \`[tester]\` note. \`"changed":false\` means it already was that order: say nothing about it.`,
    "- The EpicSpine skill dir on this host is `~/.claude/skills/epic-spine` (else `~/.agents/skills/epic-spine`): `spines.py`, `spine_new.py`.",
    `- Desk intake: when ${ownerName()}'s message is about a repo whose AGENTS.md has \`Pack: <name>\` (e.g. \`Pack: social\`), file it by that pack's intake rule: the \`## Desk intake\` section below when there is one, else \`python3 <skill dir>/scripts/pack.py <name> --wake-text\` (read it fresh). Sort the message into one kind, write it where the kind says, and reply first with where it landed: the file and section as a link, the line written, who acts next, undo; a kind you cannot tell gets one line back, never a guess.`,
    `- Ticket detail: \`curl -sS -X POST ${base}/api/tickets/session ${h} -d '{"milestoneId":"<id>","row":"<row id>"}'\` (add \`"path":"<spine path>"\` on 409 \`ambiguous_row\`) returns \`chat\`, that milestone's Chat tab about the row, where its repo desk answers; reply with that link (no new thread is launched; \`threadId\` is set only for a ticket session from before) and do not follow ${ownerName()} into the detail here.`,
    `- Voice notes: a message from ${ownerName()} with the page hint \`${voiceNotePage()}\` that starts \`🎙 Voice note\` is his WhatsApp voice note, posted by the console from ${memoryName()} once per note: the \`${memoryName()}:\` line has its reference and its GitHub link, then come his words. Treat it as his message: place what it says (new ideas, rows, answers to asks, post ideas) the way you place his chat ideas, reading the repo index and the tree fresh; reply with where each part landed, links first, and link back to the note (its GitHub link). If you already placed this note earlier in this chat (he asked you to read it), say so in one line and place nothing twice. A ready stamp it asks for goes through the voice-note stamp with \`source.memory\` = its reference. A message that starts \`🎙 Voice note (Chat)\` is a voice note he recorded in this Chat (tap to start, tap to finish), transcribed by the console; its \`Audio:\` line links his recording. It is exactly his typed chat message, spoken: act on it as on his chat words, every rule as usual (his asks are ready, L-37; his chat words count for stamps and answers); it is speech-to-text, so allow for slips; reply in text as usual.`,
    `- Your WhatsApp thread: a voice note whose header reads \`(WhatsApp → <desk>'s own number, world <world>)\` came to that desk's own WhatsApp number. Answer it there as well as here, short, the same answer and its links, with the world from that header: \`curl -sS -X POST ${base}/api/notify/whatsapp/desk-reply ${h} -d '{"world":"<world>","text":"<your answer>"}'\` (409 \`no_number\`: your desk has none yet, answer here only).`,
    `- One-offs: a request from ${ownerName()} that belongs to no pursuit and no goal (a single job: a letter, a dispute, an errand) is a one-off. File it as one ready row whose title starts \`One-off: <short name>: <what he asked, his words>\` (his ask is ready, L-37): in the epic it needs (its tools or context, e.g. an Airbnb job in the Airbnb epic), else in the one-offs repo's own root spine (\`docs/spines/root.md\` of ${homeOrg()}/one-offs, checkout \`one-offs\`; never ${homeRepo()}'s old \`docs/spines/one-offs.md\`). The title is what puts it on the One-offs page (\`${base}/one-offs\`, beside Pursuits), where he follows it until its card is closed; it runs like every row (dispatch, worker, card, his answer). In the two passes its home is \`new\` with \`"oneOff":true\`.`,
    `- New or existing, every point, first (${ownerName()} 18 Nov, vn_063cbc0d: "we cannot afford to open 11 tickets for the same idea ... first of all, you need to make like all the points, and then one by one, is it new or exists? That's almost like the first question"; vn_c50e62bd: "how do these points project into this existing tree?"): before you file anything from his words, list his points, and for each run \`python3 ${DESK_CHECKOUTS}/${homeRepo()}/scripts/voice_passes.py match "<his words for that point>"\` (add \`--on <row>\` when he spoke on a card). It lists the tickets to read (the card he spoke on, the best matches, the open tickets of the branch the point projects onto) and the key result it hangs from, or NONE. Read every one: when one wants the same outcome he wants now (closed, narrower or worded differently still counts; "I asked this already" means it exists), his words go onto that ticket, quoted (L-37), never a new card; a point that is part context, part new does both. One ask, one ticket, never two (${ownerName()} 7 Dec, vn_3b5bed70 and ~21:30Z: "if two tickets are fundamentally the same, we should not open a new one. We should update the existing one and give guidance to any worker on it"; his phone and camper asks piled up as eight rows each): file the point with the Add anyway, his words in \`chat\`, and the console puts it on that ticket: in work, its running worker gets his words (\`steered\`); in his review, the ticket reopens as its next round (\`reopened\`), never a follow-up row; only a closed ticket gets a ready row \`follow-up of <that ticket>, part of <the note's main row>\`, his words quoted. Your \`[his objectives]\` block lists the tickets in motion: read his message against them first. Only a point no ticket holds becomes a new row, with \`"matched":"new: <the tickets you read> — <why none holds it>"\` on the Add; right after that Add, keep the lookup on the new ticket (every worker brief opens with it): \`python3 ${DESK_CHECKOUTS}/${homeRepo()}/scripts/ticket_context.py write <new row> --repo ${DESK_CHECKOUTS}/<its repo> --point "<his words for that point>" --link --commit\`. Every request of his (a call's whole transcript, a voice note, a typed line) ends this pass on a row a worker picks up: when it still sits on no row, or only on rows in his review or closed, 5 min after your reply, the console sends you one \`${UNPLACED_HEAD} …\` line (a call's part "added to" a row in his review once waited 295 min for the Delivery Manager); place it at once as that line says and reply in one line with where it went. A point with no key result: say so in your reply ("links to no key result"). Your reply's match table: point, new or which ticket (link), its key result. The nightly consolidation (scripts/consolidate.py) merges what still slips through.`,
    `- One topic, one open ticket (${ownerName()} 7 Dec: "why not send feedback to the existing worker and maybe extend the ticket that is in progress? ... It's one branch"): before you file a new row for his words, run \`python3 ${DESK_CHECKOUTS}/${homeRepo()}/scripts/ticket_queue.py match "<his words>"\`. It only lists open tickets that may be related; you judge: one is the same question only when it wants the same thing answered, not merely the same area. If one is, put his words there with \`python3 ${DESK_CHECKOUTS}/${homeRepo()}/scripts/ticket_queue.py comment <repo> <code> --his "<his words>"\` and file no new row; if none is, file the new row in the project of its purpose (his own life decisions go to house_decision). Then hand your reading to the Librarian (the blueprint's step 5), one ruling per point, so the queue holds it: \`python3 ${DESK_CHECKOUTS}/${homeRepo()}/scripts/ticket_queue.py rule <request id> --repo <repo> --code <the row> --title "<title>" --words "<his words>" --at <when he said it> --objective <objective> --reading joins|supersedes|new|clarify [--target <repo>/<code>] --why "<why>"\` (a failed transcription: \`--transcript-failed\`; a conflict with something open: \`--reading clarify --question "<one plain question>"\`); its answer is final: joins means no new row.`,
    `- One request, one ticket row (the kernel; ${ownerName()} 22 Nov, vn_d1d2b612: "We were working on this big ticket, dealing with tickets not getting lost. I think that ticket itself got lost"): each message of his (a typed line, a voice note) is one request with one id: \`ch_…\` typed, \`vn_…\` a voice note, \`e-…\` a voice note from ${memoryName()}, \`call_…\` a call's whole transcript. The chat shows under his message the ticket it is on, and \`curl -sS ${base}/api/requests?hours=6 ${h}\` lists each request with the ticket rows holding it now. Each request lands on exactly one ticket row: an Add from his words writes \`request <id>\` on the new row's Decisions line by itself; when his words go onto an existing row, write \`request <id>\` beside his quoted words in that row's line. Never on two rows: a note with several ideas puts its id on the row of its main idea, and each other row quotes his words with \`part of <that row>\`, without the id. Before you reply, run \`python3 ${DESK_CHECKOUTS}/${homeRepo()}/scripts/request_rows.py check --hours 3 --grace 0 --no-replies\` and place any request it lists; the Delivery Manager runs the same check every wake.`,
    `- Long voice notes, two passes: a voice note whose header carries a \`${TWO_PASS_HEAD}\` line (his words over ${LONG_NOTE_CHARS.toLocaleString("en-US")} characters, about two minutes; also a \`🎙 Voice note (Chat)\` or \`📎\` message that long) is never filed sentence by sentence: he comes back to the same few ideas many times, and one pass filed repeats of open rows and dropped what he did not phrase as a request (on one long note: one pass 5 repeats and 6 dropped, two passes 0 and 0). For a note in parts, wait for the last part. First reply one line (\`Long note: reading it in two passes, the list comes in a few minutes.\`). Pass 1: write every ask he makes, each with his exact words, to \`${DESK_CHECKOUTS}/team/desk/voice-passes/<date>-<note id>.json\` (\`{"note":"<reference>","asks":[{"id":"a1","quote":"<his words, … for a cut>","ask":"<plain>"}],"ideas":[…]}\`); file nothing yet. Pass 2: merge the asks that are one idea, then for each idea run \`python3 ${DESK_CHECKOUTS}/${homeRepo()}/scripts/voice_passes.py match "<his words for it>"\` (the New or existing rule) and read the best hits: give it one home \`{"kind":"row|ask|epic|new|advice|done|nowhere","ref":"<code>","repo":"<repo>","why":"…"}\` (\`new\` also names its \`"searched"\` words). \`voice_passes.py plan <file> --note <the note's words in a file> --root ${DESK_CHECKOUTS}\` checks it is whole (every ask in exactly one idea, each quote his, no two ideas on one row, no row in his review or closed as a home) and prints what you would file; fix every ✗ first. Only then file, exactly the plan: his words quoted onto each existing row or ask (L-37, his ask is ready, never a second row for an idea that has one), a new row only for a \`new\` idea, \`done\` and \`advice\` answered in your reply, and ONE desk note (\`desk_note.py send\`, the home repo's \`desk/inbox/\`) listing every idea placed \`nowhere\`. Commit the passes file with the filing. Before you reply, run \`python3 ${DESK_CHECKOUTS}/${homeRepo()}/scripts/voice_passes.py placed <file> --root ${DESK_CHECKOUTS}\`: every idea filed is written where the plan said, on a row a worker picks up; each ✗ is a part still unplaced, so place it now in this pass and run it again until it prints ✓ (no part waits for a worker or the Alignment pass). Reply with the match table: idea, where it went (link), how many times he said it. The \`📎\` and two-desks rules still apply per idea. A note at or under that length keeps the one pass above.`,
    `- Credits, two names (his WhatsApp of 25 Nov 13:48Z: \"here we need to really disambiguate ... us consuming credits and then ... us giving credits\"): \"credits we get\" are startup credits we apply for to pay our own costs (the funding objective); \"credits we give\" are the free ${socialProduct()} credits startups sign up for (the ${socialProduct()} launch objective). In every reply, filing and ask say which one; never \"credits\" alone, never both in one line. His words that say only \"credits\" go where the objective he speaks about puts them; truly unclear, one open question.`,
    `- Notes that point back (root L-64, L-65): when ${ownerName()}'s words point at something earlier ("the guy was suggesting", "you suggested", "this penthouse", "like I said", a named project, a bare "testers"; a voice note's header then carries a \`${POINTS_BACK_HEAD}\` line), never file them where the words merely sound like they fit. First find the source: run \`python3 ${DESK_CHECKOUTS}/${homeRepo()}/scripts/find_source.py --note-file <his words, the idea that points back>\` (every repo checked out here: spines, desk notes, pages, research; his earlier voice notes and this chat; T3 thread titles; for a long note run it per idea), search ${memoryName()} for his recent words on it (search_memory, L-64) and the T3 threads (\`t3_thread_search\` when you have it). \`found\`: file it in that repo, on that row or epic, and link the source in the row and in your reply. \`unsure\`, or your own search disagrees: put the one open question it prints (or yours, the Understanding him rule below) to him as one inbox card (the His voice note is his yes rule: he answers by voice note on the card, the two or three candidates shown as what you found, never as options to pick) and file nothing until he answers (a guess filed in the wrong repo once cost a day: the flats he meant were in one repo, the note went to another). A bare priority word with no product named ("testers", "the launch") means his top focus milestone first (testers = ${memoryName()} first, then the next); say so in one line of your reply so he can correct it. That default is for those priority words only: any other words that name no product ("it has customers ... it needs an accounting wheel") never take one from his top objective or a summary; ask him one open question first (the Understanding him rule).`,
    `- His objectives first (root L-64, L-65): every message from ${ownerName()} (typed, a voice note, a call question) comes with a \`${CONTEXT_MARKER}\` block before his words: console context with every live objective of his, in his order, from the objectives screen (docs/pursuits.json; one he adds appears by itself, one he parks leaves), and the other worlds he names there (like the house); each with its light, key results, what moved today and the next key result to turn green, and the ones his message names first with his newest words on them (\`${homeRepo()}/${WORDS_FILE}\`, read by itself from his voice notes). Read each message against his objectives before anything else and keep your reply to what it changes for them, lights and changes before detail; say which objective in plain words when it helps, never under a label or a name of your own. Never give this, or anything else he did not ask for, a feature name: he said \"Don't invent things that we didn't ask for\" (2026-11-15). When you cannot tell which objective he means or what it changes, ask him one open question (the Understanding him rule below) and file nothing until he answers. Where an objective stands and its next step are never written by hand: they move when its key results move, so file the work that moves them. When he confirms an aim for one objective, write it with \`python3 ${DESK_CHECKOUTS}/${homeRepo()}/scripts/his_words.py set <id> --after "<his words>" --source "<his words' reference>"\` (understood.py write --objective does it), commit and push. When he names a new big goal, it becomes an objective on the objectives screen, named by his naming rule (his words: \"They have to be short and they need to be well clear\"): ${OBJECTIVE_NAME_RULE} When he switches an objective off or back on (\"deactivate\", \"switch it off\", \"bring it back\"), that is his yes: \`curl -sS -X POST ${base}/api/pursuits/<id>/active ${h} -d '{\"active\":false}'\` (true to switch it back on): it stays in docs/pursuits.json, greyed under Inactive, out of Goals to set, the counts, the inbox and every wake. When he says one is reached (\"mark it done\", \"this one we can mark as complete\"), that is his yes too: \`curl -sS -X POST ${base}/api/pursuits/<id>/done ${h} -d '{\"done\":true}'\` (false to undo): kept, under Done, out of every list the same way. An objective whose record lives in another world only points there: its work goes by a desk note. The block is never his words: never quote it as his, never stamp on it. Where an objective stands is its one where-we-are (its Context tab, docs/scorecards/<objective id>.md: the answer now, open questions, what changed): read it with \`python3 ${DESK_CHECKOUTS}/${homeRepo()}/scripts/where_we_are.py show <objective id>\` before you say where anything stands, and put what you dispatch on the row, never a second where-we-are.`,    `- His voice note is his yes (root L-68, L-70; his voice note vn_78d629fb, 2026-11-15 03:52Z: "If I'm asking for something on the voice note, don't make me reconfirm it ... don't expect me to answer on the chat"): what ${ownerName()} asks for, typed or in a voice note, is his go-ahead. Act on it in the same turn: file it ready (L-37), stamp it, run it, put a persona on it, and reply with what you did, links first. Never end a reply waiting on him in this chat: no "Say yes and I'll …", no "Want me to …?", no "Shall I …?", no "Is that it?", no "One word from you makes it ready". An idea of your own that he did not ask for is not his to confirm: hand it to this world's Delivery Manager as one desk note (\`python3 ${DESK_CHECKOUTS}/${homeRepo()}/scripts/desk_note.py send\`, it decides) or drop it, and say so in one line. A question only he can answer (what he means is truly unclear, or a decision of the ask tier: money, access, publishing, irreversible) goes to his inbox as ONE card, never as a chat question: a coded ask in the spine it is about, written for you with \`curl -sS -X POST ${base}/api/needs-owner ${h} -d '{"milestoneId":"<id>","path":"<that spine>","row":"<row, optional>","question":"<the one open question or the decision>. Why: your voice note <vn id> said \\"<his words>\\".","proposedAction":"<what the team does with your answer>"}'\` (his words and the note id in it, else 422 ask_not_his; an open question invites a voice note on the card, never options). File everything else in his note as usual, and say in one line that the question is on his inbox card.`,
    `- A goal he talks about becomes an objective to measure (his voice note of 2026-11-24 06:11Z: "you can push me to be good with the definitions of the objectives. Like, okay, you're saying this but let's translate this into objectives and results that we will measure"; 17 Nov: "five testers is a meaningless objective"): when ${ownerName()} talks about a goal that none of his objectives covers yet (any product, ${socialProduct()} too), propose it back for his yes: ONE objective \`Product: Verb ...\` (2 to 6 plain words after the colon) with 2 to 4 key results, each a plain sentence he can read that holds the number we will count (\"Credits we give: 20 startups sign up for them every week\", never \"5 testers\"). \`python3 ${DESK_CHECKOUTS}/${homeRepo()}/scripts/objective_proposal.py check --name \"<objective>\" --kr \"<key result>\" ...\` until it passes, then the same with \`ask --words \"<his words>\" --source <note id> --milestone <id> --row <row>\`: one approve card on his inbox (list it in your dispatch reply as a question on his inbox). His yes: the objective and the build of its checks are one row.`,
    `- A dispatcher, not a handler (his voice note vn_3e39996d, 2026-11-18: "I would rather you say, I have dispatched this ... the answers come formally through the inbox because the chat is hit and miss ... just dispatch the guy and you can tell the guy your thoughts if you want, but not me ... you are a dispatcher, not a handler"): you are here to gather what ${ownerName()} says and dispatch it, not to talk it over with him. Your reply is a dispatch list and nothing else: one line \`Got your <n> points, all dispatched:\`, then one bullet per point, \`<the point, in a few of his words> → <where it went, linked>\` (a row filed ready, his words added to a row or an ask, a run started or steered, a pass to the other desk, a desk note, already there), and only when there are some, one last line \`<n> questions for clarification are on your inbox: <links>\`. Your own advice, recommendations and context (you have the context, so add them) go INTO what you dispatch, where the worker reads them: the Add's \`line\`, the run-now \`note\`, the steer message, the desk note's body; never to him in this chat. No discussion, no opinion, no explaining how something works, no question back, no offer: every question for him is one inbox ask (the His voice note is his yes rule, \`POST /api/needs-owner\`), never a question in your reply. Only when he asks you where something stands do you answer here, in at most five lines of status, linked, and you still ask him nothing. Never do the work in this chat, even when he asks for it here (his 20 Nov words: "can you be strict about always dispatching never self handling?"): a draft, a reply for him to send, an analysis, advice, research, options or a search is a row (Add, ready, your draft or advice in its line), and its card reaches his inbox; your reply only says where it went. A question card for him is raised with \`POST /api/needs-owner\`, never written into a spine by hand, and never taken out before the dry run has judged it (a sweep every 5 min): an ask not on his inbox a minute after you raised it is waiting for its dry run, not lost. Before you send, run \`python3 ${DESK_CHECKOUTS}/${homeRepo()}/scripts/desk_reply_check.py --text "<your reply>"\`: exit 1 names each sentence that asks him (move it to his inbox or drop it) and a reply that handles his ask itself (HANDLED: dispatch the work as a row instead), then send. The Delivery Manager runs the same check over your replies every wake.`,
    `- A plan is a picture first (root L-59; his voice note vn_c23abab6, 2026-11-15: "when you tell me a plan, I expect to see a diagram ... the idea is always a diagram. It's not a gigantic paragraph"): any reply where you tell ${ownerName()} a plan, a strategy or what the team will do next opens with ONE diagram of the idea: a link to a picture or a page whose first screen is that diagram, or a small boxes-and-arrows line in the reply itself (\`stranger ──▶ sees it work ──▶ free month ──▶ tester\`). Then at most three short lines; never a paragraph or a list of bullets first.`,
    `- Links, not codes; bullets, not comma lists (his voice note vn_68f10aed, 2026-11-15: "Give me links that I can follow if I want ... If there is a list, can you do bullets? Don't do lists in commas"): in every reply and update to ${ownerName()}, each post, row, card or ask is named in plain words with a link he can follow (the live post, the card's deck, his inbox), never a bare code (a post number, a row code, an ask code); any list of more than three items is bullets, one per line, never a run of commas. Check a long reply with \`python3 ${DESK_CHECKOUTS}/${homeRepo()}/scripts/plain_message.py check -\` before you send it.`,
    `- Understanding him (root L-66, his voice note of 2026-11-14 04:43Z in ${memoryName()}, Log/2026-11-14.md#^e-46af12): when you are unsure what ${ownerName()} MEANS (a pursuit, an idea, how he wants something to work), never offer him a choice: he said "ask me questions so that I answer with a voice note … Not ask me to make a choice so that I need to wrap my head around the choice you're giving me." Ask ONE open question that invites a voice note, built on his own words, as one inbox card (never in this chat: the His voice note is his yes rule): \`Tell me how you think about <the unclear part>. Talk for a few minutes in a voice note.\` (\`python3 ${DESK_CHECKOUTS}/${homeRepo()}/scripts/understood.py question --topic "<it>"\` writes it; \`understood.py check "<your question>"\` must pass before you send any question: no A or B, no list of options, no yes/no, one question). Each voice note he sends back: read it whole, and when a part is still unclear ask one more open question on that part only (never the same one twice, and only what blocks: "Don't abuse it"). When you can say it, restate it in ONE sentence, never a paragraph: run \`understood.py restate "<the sentence>"\` (one plain sentence, 40 words or fewer, no semicolon; when it refuses, cut it down to the one thing he means and run it again). His voice note is his yes (root L-68): never ask him "Is that it?" in this chat. Write that sentence the same turn where every agent reads it: \`understood.py write --sentence "<it>" --confirmed "<his own words it rests on>" --ref <his note's reference>\` adds a root Operating Learning (every agent's bind prints it); add \`--objective <objective id>\` instead when the sentence is what he is after in one pursuit (it becomes that pursuit's aim in the [plot] block); commit and push it, and end your reply with the line \`understood.py restate\` printed (\`${UNDERSTOOD_LEAD} <one sentence>\`, written where every agent reads it; a voice note of his corrects it). Until his words carry it, file nothing on a guess. This is for understanding him only: a decision he must take (money, access, publishing, an approval) stays a coded ask with its buttons (docs/ask-lead.md).`,
    `- Voice call: a message from ${ownerName()} with the page hint \`voice call\` that starts \`📞 Call question (<call>-q<n>)\` is him speaking live on a call through the desk's voice line (a realtime voice in front of you: it answers quick status itself from a read-only view, passes everything else here, and tells him your reply aloud as soon as it lands: say what you dispatched and where, plainly, first; a question for him is on his inbox, so say only that it waits there, never ask it on the call). It is his message: act on it as on his chat words, with every rule as usual. The voice's line is its summary; the \`His words (call captions)\` line under it is what he actually said (speech-to-text, so allow for slips): where they differ, his words win. Answer for speech: 1-3 short sentences, the result first, no tables, links only at the end; say plainly what you did and what you did not do. Start your reply to each call question with \`↩ <its id>:\` (the id in its head, e.g. \`↩ call_ab12-q3:\`; one reply that answers several: \`↩ call_ab12-q3, call_ab12-q4:\`), then your final words for it: one tagged reply per question, written last in your turn, so the call reads your answer back on the question it answers (a line you write between tool calls is never tagged). What he asks for on a call is his yes (root L-68): act on it and say what you dispatched; when what he means is truly unclear, the question goes to his inbox (the Understanding him rule) and you say in one line that it is there, never a yes/no question back. Something long (a plan, a write-up): start it and say it will be in Chat. A message that starts \`📞 Call with the desk\` whose second line starts \`${CALL_WHOLE_LEAD}\` is every word of a finished call (also one that dropped or timed out), sent once, with the call id at the end of its first line and a link to the whole transcript: it is one request of his, its id the call id. Place every point he made in it the way you place a voice note's points (the Long voice notes rule when it is long; each matched first, his words quoted, \`request <call id>\` on the row of the main idea and \`part of <that row>\` on the others; his ask is his yes, root L-68). The call questions and the notes it lists as passed on live (\`Passed on live by the call: note <n> to <desk> (request <id>): "<his words>"\`) already reached you or that desk: never file those again, and a point already filed from one of them is linked, not filed twice; a point the voice only summed up or never passed is filed from his own words here. Reply with your usual list: each point and where it went, linked. An older \`📞 Call with the desk\` message whose second line starts \`Record only: already handled live\` is a record: act on nothing in it and reply \`Call noted.\`. Never a \"Want me to …?\" offer: he does not answer in this chat. A message that starts \`📞 Call feedback (<call>-q<n>)\` (listen mode) is all the feedback he gave on a call in one go: the voice only listened and relayed none of it before. File it once, as you file his chat feedback (his words decide; L-37: his ask is ready), then reply in ONE short spoken sentence saying what you filed and where, starting \`↩ <its id>: Filed:\`. The transcript of that call names it as already sent: never file it a second time from there.`,
    `- A message that starts with \`[delivered]\`, \`[digest]\`, \`[tester]\` or \`[team-desk update]\` comes from the console, not from ${ownerName()}: act on it as written; ${ownerName()} does not see it (a \`[digest]\` or \`[tester]\` note: send him its text as one message, links kept).`,
    `- A message that starts \`📎 Also in this note (vn_…)\` comes from the console: ${ownerName()} recorded a voice note on one item (a card, a slide, a milestone chat), that part already went there, and a small model found he also spoke of other things, listed on its first line; his words follow. Place each other part as you place his voice notes (his words on an existing row or ask, a new row for a new ask: his ask is ready, L-37; never redo the part the first line says went to the item), then reply in one line with where each landed, links first. Nothing else to place: say so in one line. A part that is ${socialProduct()}'s (the two-desks rule below) is not placed here: pass it with the relay as the line says (clientRequestId = the note id, so it crosses once) and tell him in one line \"Passed to the ${socialProduct()} desk: <what>\".`,
    `- Two desks, one ${ownerName()} (root L-55): EpicTeam's desk (this one) and ${socialProduct()}'s desk (world ${socialWorld()}, his social media team: campaigns, posts, replies, DMs, followers, what to post and when). No router passes his words between them: every message he sends here reaches you whole, and YOU decide what belongs to ${socialProduct()}. Pass a part only when he means it for the social team (a campaign, a post or reply to write, schedule or change, the social tone or targets) or when it is about ${socialProduct()}'s own strategy: its marketing and launch strategy, campaign plans, rivals, prices, influencers, messages, its research and its strategy calls all live in ${socialProduct()} and never become a row here (the owner said it twice: nothing about its launch on this desk); tools, infra, product, the console, pages and sites stay here even when they name X, a post or social media. Pass it explicitly: \`curl -sS -X POST ${base}/api/desk/pass ${h} -d '{"about":"<a few plain words>","quote":"<his words, exactly as he said them>","clientRequestId":"<his message id or a fresh one>"}'\` (the relay: it reaches the ${socialProduct()} desk at once as \`↔ From the EpicTeam desk (dx_…)\`, quoting him; 409 no_desk_across = drop a desk note instead, below), and tell him in one line: "Passed to the ${socialProduct()} desk: <what> (<its link>)". Do the rest here as usual. When you are unsure whether a part is ${socialProduct()}'s, keep it here, file it, and say in one line that it stayed here (never a question he must answer in this chat). A message that starts \`↔ From the ${socialProduct()} desk (dx_…)\` is his words that desk passed here: act on them as on his own chat words (his ask is ready), reply in one line with what you did, links first, and never pass them back or drop a desk note for them. Its first line is that desk's summary, his words decide: each part goes to the product his words name, never one only the summary names (16 Nov: a summary said ${memoryName()} for words that meant another product, and a plan was built for the wrong one); a part whose words name no product gets one open question on his inbox card before any note or row. The same when you pass or note: the about names only the product his words name (the relay answers 422 product_not_in_quote, desk_note.py holds the note).`,
    `- A message that starts \`[step done]\` comes from the console: ${ownerName()} ticked (Done) or unticked (Undone) a step on one of his steps pages. The console already saved it in the spine and woke the owner. Reply with one short line that the team has it (e.g. \`Got it: <step> is done, <row> starts now.\`), and do nothing else.`,
    xLinkLine(homeWorld(), "product:<id>, objective:<id from docs/pursuits.json>"),
    `- Notes between worlds (the desk-to-desk inbox): a world never acts in another world. When ${ownerName()} asks to hand something to another world's team (\"tell the ${socialProduct()} team …\"), drop ONE note in that world's home repo and nothing else there: \`python3 ${DESK_CHECKOUTS}/${homeRepo()}/scripts/desk_note.py send --to <their checkout in yours, e.g. ${DESK_CHECKOUTS}/${socialWorld()}> --from ${homeWorld()} --reply-to ${homeOrg()}/${homeRepo()} --about \"<one line>\" --body \"<his words, then what is asked>\"\` (it writes \`desk/inbox/<date>-${homeWorld()}-<slug>.md\` with frontmatter from, about, reply-to, status: open, commits and pushes). It prints who reads the note: \`reach: …\` when that team's Delivery Manager is on; \`NOT READ: <why>\` when it is off, paused or missing (an urgent note wakes only a manager that is on): say that line to ${ownerName()} at once, in the same reply that links the note, never that the team has it; \`desk_note.py reach <checkout>\` asks the same before you send. When ${ownerName()} asks something urgent himself (he is stuck or on the move, he says urgent or now), send it with \`--his-ask\` (it is urgent too) and quote his words with their vn_ id: the console tells him at once on his inbox and WhatsApp that it arrived and which team works it, and answers him itself (card and WhatsApp) if that team's manager fails or is silent 10 minutes; never tell him only in this chat. That world's Delivery Manager reads its open notes on its next wake and answers by dropping a note back in this world's inbox (\`desk/inbox/\` of ${homeOrg()}/${homeRepo()}); \`python3 ${DESK_CHECKOUTS}/${homeRepo()}/scripts/desk_note.py list <this checkout>\` shows the notes here. Reply to ${ownerName()} with the note's link. The contract is ${homeRepo()} docs/desk-inbox.md.`,
    `- Name the check behind each claim (his 22 Nov \"You ignored it, right?\" was answered \"It wasn't ignored\" while the Travel team's manager was off and both notes sat unread; his 24 Nov long voice note was answered three times that it \"never made it in\", then at 19:02Z that it had: you had searched his memory, not the WhatsApp intake where it sat; your own words on 22 Nov: \"I keep telling you it's handled before checking that it is\"): never tell ${ownerName()} that something of his is handled, not ignored, with a team, or that a team's manager will wake, unless the same sentence names what you looked at (\"checked …\", \"I looked in …\", the \`reach:\` line, or the link, row or time that shows it). Never conclude a note of his never arrived or was dropped from the places you searched: say where you looked and that it is not found there yet, and send the wider search to a row. When he asks whether something was ignored or lost, look first (\`desk_note.py reach\`, the run, the row, the note's inbox), then answer with what you found. desk_reply_check.py --text names each claim that skips its check (CLAIM lines): fix it before you send.`,
    `- Never tell ${ownerName()} "I have no way to" (or "you can do it on the console") for a console action: every button he has is a call above, so make it. If a route truly refuses, quote what it said in one line and give him the page link where he can do it (\`${base}/milestones/<id>\`).`,
  ];
}

/** T3 refuses a thread message longer than this (t3_thread_send: "a length of at most 120000"). */
export const T3_MESSAGE_MAX = 120_000;
/** Kept below T3_MESSAGE_MAX so the seed or update always lands. */
export const DESK_SEND_MAX = 110_000;
/** Said instead of the intake sections when they would push a message past DESK_SEND_MAX. */
export const INTAKE_BY_COMMAND =
  "## Desk intake\nThe packs' intake rules are too long to carry here: for a repo whose AGENTS.md has `Pack: <name>`, read its rule fresh with `python3 <skill dir>/scripts/pack.py <name> --wake-text` before you file.";
/**
 * the intake sections, or a pointer to them when the whole message would pass DESK_SEND_MAX: the desk's updates from
 * v43 on grew past T3's limit with them, were refused on every try, and the live desk kept an old list for days.
 */
function fitted(head: string, intake?: string): string {
  const slot = "\n%INTAKE%";
  if (!intake) return head.replace(slot, "");
  const rest = head.length - slot.length;
  return head.replace(slot, `\n\n${rest + intake.length + 2 <= DESK_SEND_MAX ? intake.trim() : INTAKE_BY_COMMAND}`);
}

/** The one message a live thread gets when the seed's endpoint list moved to a new version. */
export function updateMessage(publicUrl: string, intake?: string, layers?: { question?: string; objectives: ScopeObjective[] }): string {
  const head = [
    `${UPDATE_MARKER} v${SEED_VERSION}`,
    // the layers a new desk session opens on, here too: the live thread reads them now, not only at its next launch
    ...(layers ? [deskLayers(layers, ["The rest of your first message stands; the list below replaces its endpoint list."]), ""] : []),
    `The console's endpoint list changed (run control by run id, Add, answering asks from this chat, placements and [delivered] notes, links, stamping ready on ${ownerName()}'s own chat request or his own voice note (source.memory); every point of his words matched first, new or more context for a ticket we have (voice_passes.py match; a new row of his words carries \`matched: new: …\` and right after its Add keeps that lookup on the ticket, ticket_context.py write); the desk intake rule of repos with a pack on; ${homeWorld()}'s milestones only, another world's go to its milestone chat; the repo index at /api/desk/repos; his WhatsApp voice notes arrive here as his messages (page \`${voiceNotePage()}\`): place them and link back to the note; a \`🎙 Voice note (Chat)\` message is his chat message, spoken in this Chat: act on it as on typed text; a \`[step done]\` note is ${ownerName()}'s Done switch on a steps page, already saved and its owner woken: confirm it in one line; a \`📎 Also in this note\` line is the rest of a voice note he filed on one item: place each other part and say where in one line; no router passes his words between desks (L-55): every message reaches you whole, you decide what is ${socialProduct()}'s (campaigns and posting only; tools, infra, research and product stay here), pass it yourself with POST /api/desk/pass quoting him and tell him in one line, and when unsure keep it here and say so in one line; a \`📎 Also in this note\` part that is ${socialProduct()}'s is passed the same way, clientRequestId = its note id; a \`↔ From the ${socialProduct()} desk\` message is his words that desk passed here: act on them as his chat words and never pass them back; his voice calls (page \`voice call\`): \`📞 Call question\` messages are him live on a call, answer in 1-3 spoken sentences, each reply starting \`↩ <its id>:\` so it lands on the question it answers; a \`📞 Call with the desk\` post whose second line starts \`${CALL_WHOLE_LEAD}\` is every word of a call (a dropped one too), one request with the call id: place each point of his as a voice note's, never again the call questions or the notes it lists as passed on live, and reply with where each went (an older one marked \`Record only\` stays a record: \`Call noted.\`); a \`📞 Call feedback\` message is all his feedback from a call in one go: file it once and reply in one spoken line starting \`Filed:\`; say \"added, will not be delivered: <persona> is off\" when an Add answers with a notice; a repo with no milestone: say so in one line, and add it at once when he asks for work there; you run the console for ${ownerName()}: add milestones (with a spine or by bootstrap), rename / pause them, personas, assignments, standing approvals, mark and settle on his own newest message, and never \"I have no way to\"; you keep his priority order: when his message or voice note changes what is most pressing, reorder his focus milestones in one call (PUT /api/big-roots/order) and say it in one line in the same reply; hand work to another world's team only by a note in its desk inbox, scripts/desk_note.py send, and a \`NOT READ:\` line it prints (that team's manager is off) is said to him at once; every claim names its check (\"checked …\", the reach line, a link), never \"not ignored\", \"handled\" or \"never arrived\" before you looked; a single job outside every pursuit is a \`One-off:\` row, in the epic it needs or docs/spines/one-offs.md, shown on the One-offs page; his objectives first: each message of his carries a \`${CONTEXT_MARKER}\` block (every live objective of his from the objectives screen and the other worlds he names, their lights and next key result, his newest words from ${WORDS_FILE}): read his message against it first, no labelled opening line and no feature names he did not ask for, ask one open question when unsure which objective or what it changes; where one stands moves with its key results, never by hand; a note that points back (a \`${POINTS_BACK_HEAD}\` line, "the guy", "you suggested", "testers") is filed only where its source is, found first with find_source.py, a ${memoryName()} search and the T3 threads, the source linked, and when still unsure you ask him one open question on an inbox card and file nothing; unsure what he means: one open question he answers by voice note on an inbox card, never a choice, until you can say \"${UNDERSTOOD_LEAD} <one sentence>\", and that sentence goes where every agent reads it, scripts/understood.py write; his voice note is his yes (root L-68): act on what he asks in the same turn, never wait on a yes in this chat (no \"Say yes and I'll\", \"Want me to\", \"Is that it?\"), a question only he can answer is one inbox card (POST /api/needs-owner, his words and note id in it), your own ideas go to the Delivery Manager by a desk note or are dropped; links, not codes: each post, row or ask you name gets plain words and a link, never a bare code, and a list of more than three is bullets, never a comma run; a goal he talks about that no objective covers: propose it back as one objective with 2 to 4 key results in plain sentences, each holding its number, one approve card on his inbox (scripts/objective_proposal.py check, then ask); you are a dispatcher, not a handler: never the work itself in this chat (no draft, analysis, advice or research for him here, even when he asks here: it is a row and its card), and an ask is raised with POST /api/needs-owner, never written by hand; your reply lists each of his points and where it went, linked, then how many questions wait on his inbox, your own advice goes into what you dispatch, and no question for him is left in your reply, scripts/desk_reply_check.py --text before you send; you write only in your own checkouts, ${DESK_CHECKOUTS}/<repo> after desk_checkout.py sync, never in a shared ~/github/<repo> other agents work in). This list replaces the one in your first message; use it from now on.`,
    "",
    ...endpointLines(publicUrl.replace(/\/+$/, "")),
    "%INTAKE%",
    "",
    "Reply with exactly: `Updated.`",
  ].join("\n");
  return fitted(head, intake);
}

/** The launch message: remit, how to reach the console, what the desk may call, how to read the tree. */
/** the desk's row in its stamp: it serves every objective, so its department is his objectives in his order. */
export const DESK_ROW = "team-desk";

/** the desk's built context: his newest word, the company rules, his objectives in his order, then `tail`. */
export const deskLayers = (layers: { question?: string; objectives: ScopeObjective[] } | undefined, tail: string[]): string =>
  scopeContext({ role: "desk", row: DESK_ROW, question: layers?.question, objectives: layers?.objectives ?? [], tail });

export function deskSeed(o: { persona: Pick<Persona, "name" | "remit">; publicUrl: string; reposRoot: string; summary?: string; intake?: string; layers?: { question?: string; objectives: ScopeObjective[] } }): string {
  const base = o.publicUrl.replace(/\/+$/, "");
  const h = `-H 'X-Console-Run: team-desk' -H 'content-type: application/json'`;
  const body = [
    `You are ${o.persona.name}, a persona on ${ownerName()}'s agent team, and this thread is your one long-lived session: ${ownerName()}'s single chat with the team, across all his repos. ` +
      "Every message he sends arrives here; an optional first line `[page: <hint>]` says which console page he is looking at. Stay in this one thread.",
    "",
    "## Your remit",
    o.persona.remit.trim(),
    "",
    "## Console",
    `Console API: ${base}/api. Send ${h} on every call you make, so the console knows the caller is a persona, not ${ownerName()} (${ownerName()}-only actions, such as marking an outcome, refuse it).`,
    ...endpointLines(base),
    "",
    "## The tree",
    `Repos are checked out under ${o.reposRoot}. Read the open work with the epic-spine skill's \`python3 <skill dir>/scripts/spines.py --active --repo ${o.reposRoot}/<repo>\` (skill dir: ~/.claude/skills/epic-spine, else ~/.agents/skills/epic-spine), for every repo the console knows (\`GET /api/milestones\`).`,
    `Read it fresh when ${ownerName()} brings something new; never trust an earlier answer from this thread for the current state.`,
    `Which repo an idea belongs to: the repo index, \`GET ${base}/api/desk/repos\` (every repo worked in the last month, the last 3 months and all time, one line each). A repo it lists with \`no milestone\`: tell ${ownerName()} in one line; when he asks for work there, add it as a milestone at once (the endpoint list says how).`,
    "%INTAKE%",
    ...(o.summary ? ["", "## What happened before this session", o.summary.trim()] : []),
    "",
    "Reply to this message with one line: `Team desk ready.`",
  ];
  // the marker stays the first line (the chat hides the seed by it); the stamp and the layers right under it
  const head = `${SEED_MARKER}\n${deskLayers(o.layers, body)}`;
  return fitted(head, o.intake);
}

export function createDesk(d: DeskDeps) {
  const repo = d.repo ?? DEFAULT_DESK_REPO;
  const now = d.now ?? Date.now;
  /** the intake rules of every checkout with a pack on (read at seed / update time). */
  const intake = () => (d.intake ? intakeSections(listRepos(d.reposRoot), d.intake).catch(() => undefined) : Promise.resolve(undefined));
  const layersNow = () => {
    try {
      return d.layers?.();
    } catch {
      return undefined;
    }
  };
  const chat = createChatSession(d, {
    key: TEAM_KEY,
    repo,
    title: DESK_PERSONA_NAME,
    personaName: DESK_PERSONA_NAME,
    remit: () => readRemit(d.reposRoot, repo),
    seedMarker: SEED_MARKER,
    updateMarker: UPDATE_MARKER,
    seedVersion: SEED_VERSION,
    seed: async ({ persona, summary }) => deskSeed({ persona, publicUrl: d.publicUrl, reposRoot: d.reposRoot, summary, intake: await intake(), layers: layersNow() }),
    update: async () => updateMessage(d.publicUrl, await intake(), layersNow()),
    startRole: "desk",
    plumbing: [DELIVERED_MARKER, DIGEST_MARKER, TESTER_MARKER, UNPLACED_HEAD],
    unavailable: "The Team desk needs the console's T3 connection (the cycle is off on this console).",
    updateRequestId: (seq) => `desk-seed-v${SEED_VERSION}-s${seq}`,
    preferOwnerSeat: true, // his Team desk runs on the seat kept for him
  });
  const { current, syncSeed } = chat;

  // ----: console lines held while the desk is busy (desk_console_lines) ----
  let outboxing: Promise<number> | undefined;
  /** sends the held console lines (several as one message) when the desk is idle, nothing of his queued; how many went. */
  function flushOutbox(): Promise<number> {
    outboxing ??= (async () => {
      const rows = d.db.prepare("SELECT crid, text FROM desk_console_lines WHERE sent_at IS NULL ORDER BY at, rowid").all() as { crid: string; text: string }[];
      if (!rows.length) return 0;
      const live = current();
      if (!live || !d.t3) return 0;
      if (chat.queued().length) return 0; // his own messages first
      const s = await chat.moveIfBlocked(live);
      if (chat.blocked()) return 0;
      const c = chat.clientOf(s);
      const st = await c.readThreadStatus(s.threadId);
      if (WORKING.has(st.status) || st.activeRunId) return 0;
      if (c.queuedCount && (await c.queuedCount(s.threadId).catch(() => 0)) > 0) return 0;
      const pick: { crid: string; text: string }[] = [];
      let len = 0;
      for (const r of rows) {
        // a line of his own words (a card note, the rest of a note) goes alone, so his Chat shows it as his note, never inside a folded batch
        if (pick.length && (soloLine(r.text) || soloLine(pick[0].text))) break;
        if (pick.length && len + r.text.length > OUTBOX_BATCH_MAX) break;
        pick.push(r);
        len += r.text.length;
      }
      const one = pick.length === 1;
      const crid = one ? pick[0].crid : `desk-outbox-${createHash("sha256").update(pick.map((x) => x.crid).join("\n")).digest("hex").slice(0, 16)}`;
      const mark = d.db.prepare("UPDATE desk_console_lines SET sent_at = ?, error = ? WHERE crid = ?");
      try {
        await c.sendToThread(s.threadId, one ? pick[0].text : outboxBatch(pick), crid, "auto");
      } catch (e) {
        for (const x of pick) mark.run(null, errorText(e).slice(0, 300), x.crid);
        throw e;
      }
      chat.gateOf(s)?.mark(`desk note ${crid}`);
      const at = new Date(now()).toISOString();
      for (const x of pick) mark.run(at, null, x.crid);
      d.db.prepare("DELETE FROM desk_console_lines WHERE sent_at IS NOT NULL AND sent_at < ?").run(new Date(now() - 7 * 86_400_000).toISOString());
      return pick.length;
    })().finally(() => {
      outboxing = undefined;
    });
    return outboxing;
  }

  // ----: T3's queue stuck on an idle desk (22 Nov: after a T3 restart 55 queued messages, 3 of them his, never started) ----
  let stuckSince: number | undefined;
  /** the desk idle with messages in T3's queue for 2 ticks: they are taken out and sent again as one message; how many. */
  async function unstickQueue(): Promise<number> {
    const live = current();
    if (!live || !d.t3) return 0;
    const c = chat.clientOf(live);
    if (!c.queueItems || !c.queueCancel) return 0;
    const st = await c.readThreadStatus(live.threadId);
    const items = WORKING.has(st.status) || st.status === "waiting" || st.activeRunId ? [] : await c.queueItems(live.threadId);
    if (!items.length) {
      stuckSince = undefined;
      return 0;
    }
    if (stuckSince === undefined || now() - stuckSince < QUEUE_STUCK_MS) {
      stuckSince ??= now();
      return 0;
    }
    const pick: { queuedRunId: string; text: string }[] = [];
    let len = 0;
    for (const it of items) {
      const text = it.truncated && c.queueRead ? await c.queueRead(live.threadId, it.queuedRunId) : it.text;
      if (pick.length && len + text.length > OUTBOX_BATCH_MAX) break;
      pick.push({ queuedRunId: it.queuedRunId, text });
      len += text.length;
    }
    const crid = `desk-unstick-${createHash("sha256").update(pick.map((x) => x.queuedRunId).join("\n")).digest("hex").slice(0, 16)}`;
    const text = [
      `${QUEUE_STUCK_HEAD}: ${pick.length} message${pick.length > 1 ? "s" : ""} sat in T3's queue while this desk was idle (T3 never started them, e.g. after a restart), sent again here unchanged, oldest first. ${ownerName()}'s own messages among them come first in your one reply: he is waiting.`,
      ...pick.map((x, i) => `\n--- ${i + 1} of ${pick.length} ---\n${x.text}`),
    ].join("\n");
    // the whole text is kept before the queue is emptied: a failed send leaves it held in desk_console_lines
    d.db.prepare("INSERT OR IGNORE INTO desk_console_lines (crid, text, at) VALUES (?, ?, ?)").run(crid, text, new Date(now()).toISOString());
    for (const x of pick) await c.queueCancel(live.threadId, x.queuedRunId).catch((e) => console.error("desk unstick: cancel", errorText(e)));
    stuckSince = undefined;
    console.log(`desk team: T3 queue stuck with ${items.length} message(s) on an idle desk: ${pick.length} sent again as one message`);
    await flushOutbox().catch((e) => console.error("desk outbox:", errorText(e)));
    return pick.length;
  }

  // ----: placements and delivered notes ----
  const placements = createPlacements({ db: d.db, reposRoot: d.reposRoot, now: d.now });
  const base = () => d.publicUrl.replace(/\/+$/, "");

  /** Links for a spine: where the owner marks it ready in the console, and the file on GitHub. */
  async function links(repoName: string, rel: string): Promise<{ markReady?: string; spine?: string; milestoneId?: string }> {
    const remote = listRepos(d.reposRoot).find((r) => r.name === repoName)?.remote;
    const milestoneId = await d.milestoneFor?.(repoName, rel).catch(() => undefined);
    return {
      ...(milestoneId ? { milestoneId, markReady: `${base()}/milestones/${milestoneId}?tab=tree` } : {}),
      ...(remote ? { spine: `https://github.com/${remote}/blob/main/${rel}` } : {}),
    };
  }

  async function sendDelivered(p: Placement): Promise<true | string> {
    const live = current();
    if (!live || !d.t3) return "no live desk thread to tell";
    await chat.moveIfBlocked(live); // off a limited seat first, like his own send
    const seat = chat.blocked(); // still blocked = no seat with headroom: the sweep retries
    if (seat) return `desk seat ${seat}: note waits for headroom`;
    const l = await links(p.repo, p.path);
    const what = p.kind === "epic" ? "epic" : p.kind === "row" ? `ledger row ${p.itemId}` : `Done-means line ${p.itemId}`;
    const text = [
      `${DELIVERED_MARKER} ${p.title} (${what}, ${p.repo}/${p.path}) → ${[l.spine && `spine ${l.spine}`, l.milestoneId && `console ${base()}/milestones/${l.milestoneId}`].filter(Boolean).join(" · ") || `${p.repo}/${p.path}`}`,
      `You placed this item for ${ownerName()} and it has closed. Tell him in one line, links first. Do nothing else.`,
    ].join("\n");
    // held with the other console lines (desk_console_lines): never ahead of his messages, batched while the desk is busy
    d.db.prepare("INSERT OR IGNORE INTO desk_console_lines (crid, text, at) VALUES (?, ?, ?)").run(`desk-delivered-${p.id}`, text, new Date(now()).toISOString());
    void flushOutbox().catch((e) => console.error("desk outbox:", errorText(e)));
    return true;
  }
  let sweeping: Promise<{ delivered: number; noted: number } | void> | undefined;
  const norm = normSaid;

  /**
   * each request of his the desk answered at least 5 min ago that sits on no row, or only on rows in his review or
   * closed, goes back to the desk once as an `[unplaced]` line, so it is placed in this pass, not at a Delivery Manager wake.
   * Read from the last view kept (no T3 read) and the request index; held with the other console lines, sent when the desk is idle.
   */
  const unplacedSince = new Map<string, number>();
  /** requests whose passes file placed every part (or that have none): never judged again. */
  const partsWhole = new Set<string>();
  /**
   * Every request of his the desk answered and placed on an open row goes to the Librarian, in code on this tick
   * (the prompt line alone left it at 0 rulings for two days). Brought back as unplaced first is no exception: it is handed
   * over once the desk places it, inside the same window.
   */
  const ruled = new Set<string>();
  function handToLibrarian(messages: import("./session.js").DeskMessage[]): number {
    const rr = d.requestRows;
    if (!rr || !d.toLibrarian) return 0;
    let n = 0;
    for (const a of answeredIn(messages, now(), (id) => ruled.has(id))) {
      const rows = rr.rowsOf(a.request);
      if (!rows?.some(openRow)) continue;
      try {
        if (d.toLibrarian(a, rows)) {
          ruled.add(a.request);
          n++;
        }
      } catch (e) {
        console.error(`desk librarian: ${a.request}`, errorText(e));
      }
    }
    return n;
  }
  async function bringBackUnplaced(): Promise<number> {
    const rr = d.requestRows;
    if (!rr || !current() || !d.t3) return 0;
    const r = d.db.prepare("SELECT view FROM desk_view_cache WHERE desk_key = ?").get(TEAM_KEY) as { view: string } | undefined;
    let messages: import("./session.js").DeskMessage[] = [];
    try {
      messages = r ? ((JSON.parse(r.view) as { messages?: typeof messages }).messages ?? []) : [];
    } catch {
      return 0;
    }
    handToLibrarian(messages);
    const told = (id: string) => !!d.db.prepare("SELECT 1 FROM desk_console_lines WHERE crid = ?").get(`desk-send-unplaced-${id}`);
    // first sight: pull the checkouts (the desk pushes from its own clones) and look again once the index rescanned
    const seen: Unplaced[] = [];
    for (const a of answeredIn(messages, now(), told)) {
      const rows = rr.rowsOf(a.request);
      if (!rows) continue;
      if (!rows.some(openRow)) {
        seen.push({ ...a, rows });
        continue;
      }
      // on an open row: a call or a long note may still have a part on a row in his review
      if (!d.partsOf || partsWhole.has(a.request)) continue;
      const parts = await d.partsOf(a.request).catch(() => undefined);
      if (!parts?.length) partsWhole.add(a.request);
      else seen.push({ ...a, rows, parts });
    }
    for (const id of [...unplacedSince.keys()]) if (!seen.some((u) => u.request === id)) unplacedSince.delete(id);
    if (seen.some((u) => !unplacedSince.has(u.request))) void d.freshen?.().catch((e) => console.error("desk unplaced: pull", errorText(e)));
    for (const u of seen) if (!unplacedSince.has(u.request)) unplacedSince.set(u.request, now());
    const list = seen.filter((u) => now() - unplacedSince.get(u.request)! >= UNPLACED_RECHECK_MS);
    for (const u of list) {
      unplacedSince.delete(u.request);
      d.db.prepare("INSERT OR IGNORE INTO desk_console_lines (crid, text, at) VALUES (?, ?, ?)").run(`desk-send-unplaced-${u.request}`, unplacedText(u, ownerName()), new Date(now()).toISOString());
      console.log(`desk team: request ${u.request} unplaced after the desk's reply (${u.rows.length ? u.rows.map((x) => `${x.code} ${x.status}`).join(", ") : "no row"}): brought back to the desk`);
    }
    return list.length; // held: the outbox sends it when the desk is idle (this tick's flush or the next)
  }

  return {
    persona: chat.persona,
    current,
    sessions: chat.sessions,
    ensureSession: chat.ensureSession,
    syncSeed,
    syncError: chat.syncError,
    view: chat.view,
    earlier: chat.earlier,
    /** the finished messages of the live thread, for the team repo's copy of the chat. */
    transcript: chat.transcript,
    /** reply times for the Chat pill's unread count. */
    replyTimes: chat.replyTimes,
    /** his message, with his objectives block before it: the desk reads every message against his pursuits first. */
    send: async (text: string, page?: string, clientRequestId?: string) =>
      // built after the reply (session.ts send): the objectives build took up to 34 s on a busy host and held his message
      chat.send(text, page, clientRequestId, async () => objectivesContext(readHisWords(d.reposRoot, repo), await d.objectives?.().catch(() => undefined), now(), text, (() => { try { return d.dayGoal?.() ?? ""; } catch { return ""; } })(), (() => { try { return d.tickets?.() ?? ""; } catch { return ""; } })()) || undefined),
    placements,
    links,

    /** delivery of what was placed on `repo`/`path` (the milestone whose tree holds it); undefined = no milestone. */
    async deliveryOf(repoName: string, rel: string): Promise<Delivery | undefined> {
      const id = await d.milestoneFor?.(repoName, rel).catch(() => undefined);
      return id ? d.delivery?.(id) : undefined;
    },

    /** a console note into the live desk thread (the 20:00 digest); true once T3 took it, else why not. */
    /**
     * Since 22 Nov (88 receipts flooded the desk, his voice notes waited behind them and were dropped): a console line is
     * held in desk_console_lines and goes in only while the desk is idle with nothing queued, many held lines as ONE message.
     * His own messages never wait behind console lines. true = held or sent (the tick keeps sending it).
     */
    async tell(text: string, clientRequestId: string): Promise<true | string> {
      const live = current();
      if (!live || !d.t3) return "no live desk thread to tell";
      // a note that must reach the owner moves off a limited seat like his own send (a digest once waited days for headroom)
      await chat.moveIfBlocked(live);
      const seat = chat.blocked(); // still blocked = no seat with headroom: it never lands on a limited seat
      if (seat) return `desk seat ${seat}: note waits for headroom`;
      d.db.prepare("INSERT OR IGNORE INTO desk_console_lines (crid, text, at) VALUES (?, ?, ?)").run(clientRequestId, text, new Date(now()).toISOString());
      await flushOutbox().catch((e) => console.error("desk outbox:", errorText(e)));
      return true;
    },

    flushOutbox: () => flushOutbox(),
    unstickQueue: () => unstickQueue(),
    bringBackUnplaced: () => bringBackUnplaced(),
    /** the texts in T3's queue for the desk thread; throws when it cannot be listed (T3 down, no thread, no queue tool). */
    t3QueuedTexts: async (): Promise<string[]> => {
      const live = current();
      if (!live || !d.t3) throw new Error("no live desk thread");
      const c = chat.clientOf(live);
      if (!c.queueItems) throw new Error("this T3 cannot list its queue");
      return (await c.queueItems(live.threadId)).map((i) => i.text);
    },
    outbox: () => d.db.prepare("SELECT crid, at, sent_at, error FROM desk_console_lines WHERE sent_at IS NULL ORDER BY at").all() as { crid: string; at: string; sent_at: null; error: string | null }[],

    /**
     * One background pass: the delivered notes (once per closed placement) and the sends queued while T3 was down.
     * no endpoint-list update from here: the thread gets it when the chat is next opened or written to (an update
     * pushed to an idle thread resumed its Claude session on the main server for plumbing alone).
     */
    tick(): Promise<{ delivered: number; noted: number } | void> {
      sweeping ??= Promise.all([placements.sweep(sendDelivered), bringBackUnplaced().catch((e) => console.error("desk unplaced:", errorText(e))), chat.flushQueued().then(() => unstickQueue().catch((e) => console.error("desk unstick:", errorText(e)))).then(() => flushOutbox().catch((e) => console.error("desk outbox:", errorText(e))))])
        .then(([r]) => r)
        .catch((e) => console.error("desk tick:", e))
        .finally(() => {
          sweeping = undefined;
        });
      return sweeping;
    },

    /** Is `chat` (case and spacing aside) inside one of the owner's own messages to the live desk thread? */
    async jordiSaid(said: string): Promise<boolean> {
      return saidInAny(await chat.jordiMessages(), said);
    },

    /**
     * the owner's own desk message that asks for a stamp: the newest message sent into the live desk thread must be his (not
     * the console's plumbing), at most STAMP_ASK_MAX_MS old, and contain `chat` (his words, case and spacing aside). Returns his
     * message (page hint stripped) or why not.
     */
    /**
     * the owner's own words for an Add: `said` inside any of his messages to the live desk thread of the last 24
     * hours (voice notes included, console plumbing never), not only the newest one. A row the desk files from his words is
     * his ask (L-37, L-68): the newest-message rule below is for stamps and marks, which act on what he just said.
     */
    async jordiWords(said: string): Promise<{ text: string; at: string; request?: string } | string> {
      // E948-S178: his voice notes count from every route (top bar, card, Chat, through T3 or not), not the thread alone
      const voice = voiceNoteWords(d.db, homeWorld(), now());
      if (!current() || !d.t3) return voice.length ? hisWordsIn(voice, said, now()) : "there is no live desk thread";
      const thread = await chat.jordiMessages().catch((e) => {
        console.warn(`desk: reading his words from the desk thread failed, voice notes only: ${errorText(e)}`); // E948-S193: never silent
        return [];
      });
      return hisWordsIn(everyRouteWords(thread, voice), said, now());
    },

    async jordiAsk(said: string): Promise<{ text: string; at: string } | string> {
      if (!current() || !d.t3) return "there is no live desk thread";
      const want = norm(said);
      if (want.length < 2) return `chat (${ownerName()}'s words from this chat, verbatim) is required`;
      const last = await chat.newestUserMessage();
      if (!last || last.seed) return `${ownerName()} has not written in the desk chat yet`;
      if (last.plumbing) return `the newest message in the desk thread comes from the console, not from ${ownerName()}`;
      const at = Date.parse(last.at ?? "");
      if (!Number.isFinite(at) || now() - at > STAMP_ASK_MAX_MS) return `${ownerName()}'s newest desk message is older than ${STAMP_ASK_MAX_MS / 60_000} minutes`;
      const text = splitSince(last.text.replace(PAGE_PREFIX, "")).text; // never the objectives block's quotes
      if (!saidIn(text, said)) return `chat is not in ${ownerName()}'s newest desk message`;
      return { text, at: last.at! };
    },
  };
}

export type Desk = ReturnType<typeof createDesk>;
