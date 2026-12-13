/**
 * the browser side of "Call the desk". Audio goes straight from this page to OpenAI's realtime model over
 * WebRTC, opened with a 1-minute client key the console minted for this call (the real key stays on the server). The
 * data channel carries the model's events: this engine answers its two tools through the console (quick status, ask the
 * desk), forwards every `usage` it reports to the console's cost meter, keeps the captions and the transcript, and hangs
 * up on Hang up, the quiet timer, the 20-minute limit or a stop from the console (month cap, off switch).
 * after ~60 s with nobody speaking the voice warns once, then the call ends ("quiet"); when the owner says he is done
 * the voice says goodbye and calls hang_up, and the line closes once the goodbye has played ("bye").
 * listen mode: when the owner says he wants to give feedback the voice calls listen_for_feedback; from then on this engine
 * holds the turns (no automatic replies): now and then a pause gets one short acknowledgement ("Mm-hm."), else
 * silence; no desk answer is read, and on "done"
 * everything he said goes to the desk as one message, whose reply the voice confirms in one line ("Filed: …").
 */

import { heAskedToSwitch, NOT_ASKED } from "./switchAsk";
import { callMediaSession, stickyWakeLock } from "./keepAwake";
import { ownerName } from "@/lib/identity";
import { getCallLang, type CallLang } from "./callLang";
import { spokenToolCalls, withoutToolMarkup } from "./spokenTools";
import { lostFor, CLOCK_MARK, callLimitLine, clockNote, quietLine, spanWords } from "./timeLeft";

export interface Limits {
  callMaxMin: number;
  callWarnMin: number;
  quietHangupS: number;
  /** Seconds before the idle hang-up that the voice warns (older consoles send none: 10). */
  quietWarnS?: number;
  /** Seconds of his silence before the voice checks in "Are you still with me?" (older consoles send none: no check-in). */
  checkInS?: number;
  /** in listen mode the call hangs up only after this long without his voice (default 180), the gentle check this long before (60). */
  listenQuietS?: number;
  listenWarnS?: number;
  monthCapUsd: number;
}
export interface CallInfo {
  id: string;
  costUsd: number;
  seconds: number;
  usdPerMin: number | null;
}
export interface StartAnswer {
  call: CallInfo & { startedAt: string };
  clientSecret: string;
  expiresAt: number;
  model: string;
  limits: Limits;
  /** The session's own turn detection, put back when listen mode ends (older consoles send none: NORMAL_TURN). */
  turnDetection?: Record<string, unknown>;
  /** the greeting this page has the voice say once (older consoles send none: the OPENING_NUDGE way). */
  greeting?: string;
  /** the call runs on ElevenLabs Agents over this signed link, with these instructions (elevenSession.ts). */
  provider?: "elevenlabs";
  signedUrl?: string;
  instructions?: string;
  /** the voice of who answers this call (each manager its own); none: the agent's own voice. */
  voiceId?: string;
}
export interface Line {
  who: "owner" | "voice" | "tool";
  text: string;
  at: string;
  /** his words held in listen mode, then the id of the one desk message that carried them (the transcript folds them). */
  feedback?: string;
}
export type Phase = "idle" | "starting" | "connecting" | "live" | "ending" | "ended" | "failed";

export interface EngineView {
  phase: Phase;
  muted: boolean;
  callId?: string;
  /** What the owner is saying now (partial) and the voice's words so far. */
  hearing: string;
  speaking: string;
  lines: Line[];
  costUsd: number;
  monthUsd?: number;
  elapsedS: number;
  warn?: string;
  error?: string;
  endReason?: string;
  /** Questions with the desk still open. */
  deskWaiting: number;
  /** listen mode is on (the voice only holds what he says until he says "done"). */
  listening?: boolean;
  /** what happened while the phone was locked (line held, reconnected, or ended), said on the call screen. */
  notice?: string;
  /** the microphone under a live call: on, or stopped by the phone (screen off, page hidden) until it is taken again. */
  mic?: "on" | "lost";
  /** a section call: the card the voice is on ("card 3 of 14"), its title and its evidence link, shown on his screen. */
  onCard?: { id: string; place: string; title?: string; link?: { label: string; url: string } };
  /** who is on the line now, when the call switched partner (switch_to): his screen names them instead of the callee. */
  speaker?: string;
  /** that manager's own name and face (the owner: "you see that face, and you see that name"). */
  speakerPerson?: string;
  speakerFace?: string;
}

/** The console calls this engine makes (fetch by default; tests fake them). */
/**
 * a call started from one inbox section (its phone button): the section, its cards as the page shows them, and
 * how the page presses his own button on one of them (the same calls its buttons make) once he said yes.
 */
export interface CallFocus {
  section: string;
  cards: Record<string, unknown>[];
  press?: (p: { id: string; kind: string; button: string; words?: string }) => Promise<string>;
  /** show this card on his screen (scroll to it, mark it) while the voice talks about it. */
  show?: (id: string) => void;
}

/**
 * how a page presses his button on a card of a whole-inbox call (no section's cards on the page)
 * and files his words on an objective; CallProvider sets it on the Team desk's call.
 */
export interface CallHands {
  press?: (p: { id: string; kind: string; button: string; words?: string; milestoneId?: string }) => Promise<string>;
  show?: (id: string) => void;
  /** POST /api/briefing/answer: his words filed on the objective; returns "filed: …" or "not filed: <why>". */
  file?: (p: { id: string; name: string; words: string }) => Promise<string>;
  /** open a page on his screen (his inbox, his objectives, Home, Chat, one objective by id); returns "shown: …" or "not shown: <why>". */
  open?: (p: { page: string; id?: string; name?: string }) => Promise<string>;
}

export interface VoiceApi {
  /** `resume`: this call goes on from one just cut (the length cap, a locked phone), with its last lines (the console picks up that topic). */
  start(focus?: { section: string; cards: Record<string, unknown>[] }, resume?: CallResume): Promise<StartAnswer>;
  beat(id: string): Promise<{ call: CallInfo; monthUsd: number; stop?: string }>;
  usage(id: string, ev: { eventId: string; kind: "response" | "transcription"; usage: unknown }): Promise<{ call: CallInfo; monthUsd: number; stop?: string }>;
  end(id: string, body: { reason: string; transcript: Line[] }, beacon?: boolean): Promise<unknown>;
  status(id: string): Promise<{ text: string }>;
  ask(id: string, request: string, confirmed?: boolean, words?: string, kind?: "feedback"): Promise<{ askId: string }>;
  askState(id: string, askId: string): Promise<{ state: "queued" | "working" | "answered" | "failed"; answer?: string; partial?: string; waitedMs: number; spokenWaitMs: number }>;
  /** hang up the world's call this page does not hold (`id`: the state's activeCall). */
  endActive?(id: string): Promise<{ ended: boolean }>;
  /** a tool the console answers itself (the inbox walk: next_card, read_card). */
  tool?(id: string, name: string, args: Record<string, unknown>): Promise<unknown>;
  /** the objectives coach's relay: his words to the Team desk or the social desk. */
  relay?(id: string, args: Record<string, unknown>): Promise<{ desk?: string; state?: string; result?: string }>;
  /** the briefer's read-only lookups: exact rows from one source. */
  lookup?(id: string, name: string, args: Record<string, unknown>): Promise<{ name?: string; result?: string }>;
  /** the call page opened: the console makes the next call's link now, so the press does not wait on it. */
  warm?(): Promise<unknown>;
}

/** The media and WebRTC pieces (the browser's by default; tests fake them). */
export interface Media {
  microphone(): Promise<MediaStream>;
  peer(): RTCPeerConnection;
  /** POST the SDP offer to OpenAI with the client key; the SDP answer back. */
  exchange(sdp: string, clientSecret: string, model: string): Promise<string>;
  play(stream: MediaStream): void;
  wakeLock?(): Promise<{ release(): Promise<void> } | undefined>;
  /** the lock screen's call controls (media session); returns the undo. */
  session?(h: { hangup(): void; toggleMute(): void }): (() => void) | undefined;
}

/**
 * An iPhone mutes a hidden page's microphone, and a locked
 * phone may let the line drop. While the page is hidden the call is "away": the quiet timer does not count (his silence is the
 * lock, not him), and a line that drops is remembered. When the page is back in view the microphone is taken again if it went
 * mute, and a line that dropped while away reconnects by itself as a new call: the console's call memory gives the
 * voice the earlier talk, and the voice opens with RESUME_GREETING instead of its first-call greeting.
 */
export const RESUME_GREETING = "Sorry, we got cut off when your phone locked. I'm back. Where were we?";
/**
 * (the owner, 28 Nov 01:25Z: "the call got ... dropped again"): his 00:20Z call (call_2761225c) was cut at exactly
 * 20 minutes, mid-answer, by the line's own length cap. A call he is still talking on now goes on as a new call just before
 * the cap (the console's call memory gives the voice the talk so far), opening with this line; a quiet call ends as before.
 */
/** the call just cut that a new call goes on from (server voice.ts resumeBlock): why, and its last lines. */
export type CallResume = { reason: "limit" | "away"; lines: { who: string; text: string }[] };
/** the last lines of the call just cut, for the next call to pick up its exact topic (his call_57ef3a95: a summary instead). */
export const resumeLines = (lines: { who: string; text: string }[]) => lines.filter((l) => (l.who === "owner" || l.who === "voice") && l.text.trim()).slice(-16).map((l) => ({ who: l.who, text: l.text.slice(0, 1200) }));
export const LIMIT_GREETING = "The call reached its length limit, so I reconnected the line. I still have everything we said. Go on.";
/** the same reconnect lines on a Spanish call (his calls are mostly Spanish; call_57ef3a95 heard the English one). */
export const LIMIT_GREETING_ES = "La llamada ha llegado a su límite de tiempo y he vuelto a conectar. Sigo teniendo todo lo que hemos hablado. Sigue.";
export const RESUME_GREETING_ES = "Perdona, se ha cortado al bloquearse el teléfono. Ya estoy. ¿Por dónde íbamos?";
/** the line rolls over this long before the call's length cap (the agent's own cap counts from a moment earlier). */
export const ROLLOVER_EARLY_S = 15;
/** the call rolls over only if he spoke within this long; otherwise the cap ends it. */
export const ROLLOVER_IF_SPOKE_MS = 3 * 60_000;
/** A line that dropped while away reconnects on return only within this long; after it the screen says so and waits for Call. */
export const RECONNECT_WINDOW_MS = 15 * 60_000;
/** End reasons that a locked phone causes (anything else, his hang-up, the limits, a stop from the console, never reconnects). */
const AWAY_REASONS = new Set(["line_dropped", "quiet"]);
const hhmm = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const mmss = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0")}`;

/** OpenAI's answer when the account behind the console's key has no credit left (429 insufficient_quota). */
export const NO_CREDIT = /credit_balance_exhausted|insufficient_quota|no credits remaining/i;
export const NO_CREDIT_TEXT = "OpenAI's account has no credit left, so the call could not start (nothing was charged). Voice works again as soon as credit is added.";
export const OPENAI_CALLS_URL = "https://api.openai.com/v1/realtime/calls";
export const BEAT_MS = 20_000;
/**
 * the calls this tab hung up whose hang-up the console never got (the front door's 502 three times over, the page closing):
 * the console would hold one open for 3 minutes and refuse his next call (his note of 28 Nov: "I tried calling another
 * number in the directory, and then it didn't happen"). The next call of any line in this tab ends them first. The
 * transcript still reaches the desk: the console reads it back from the voice service.
 */
const unended = new Set<string>();
/** for tests: the calls whose hang-up is still owed. */
export const unendedCalls = () => [...unended];
export const ASK_POLL_MS = 2_500;
/** After this the console stops checking a question; its reply is in Chat either way. */
export const ASK_GIVE_UP_MS = 10 * 60_000;
/**
 * kept the desk's reply as a silent note, said only when he asked. That
 * withheld three answers while he waited ("Noted.", "I don't know"). Each reply is now said at once, at his next pause, short
 * and warm; a reply that asks him something gives its answer first, then the question.
 */
/** What ask_the_desk returns to the model: the desk has it; one warm line if nothing was said yet, then listen. */
export const HANDOFF_NOTE =
  "The desk has it; do not send it again. If you have not said so yet, tell him in one short warm line ('Sure, on it.'), never that you pass it to the desk, then keep listening. When its answer comes, you tell him at once. Until then, if he asks, it's on its way: never 'I don't know'.";
export function deskReplyNote(short: string, answer: string): string {
  return `The desk replied to "${short}":\n${answer}\nTell him now, warmly and simply, in one to three short sentences: the answer first, in the desk's facts, no ids, no lists. Then let him talk.`;
}
export function deskQuestionNote(short: string, answer: string): string {
  return `The desk replied to "${short}" and needs his answer:\n${answer}\nTell him now, warmly and simply: the desk's answer in one or two short sentences, then its question, short (for "Shall I file both now?": "Shall I file both now?"). Nothing else.`;
}
/** A desk reply that needs his answer: it asks him something (ends on a question, or asks "shall I / want me to / yes or no"). */
export function needsHisAnswer(answer: string): boolean {
  const a = answer.trim();
  return /\?["')\]]*$/.test(a) || /\b(shall I|should I|want me to|do you want|yes or no)\b[^.!]*\?/i.test(a);
}
/** the voice speaks first, with the first line from its session instructions (the console holds the words). */
export const OPENING_NUDGE = "The call just connected. Say your first line now, once, word for word, then listen.";
/**
 * the greeting is said by one response of its own, once per call. While it plays, his voice or the
 * line's noise neither cuts it nor starts another reply; a second greeting (a second item in that response, or a later
 * response that starts with it) is cancelled before it is heard and kept out of the transcript.
 */
export const greetingInstructions = (line: string) => `Say exactly "${line}" once, and nothing else.`;
/** The greeting's turn-taking is put back after this long even if its end never arrives. */
export const GREETING_MAX_MS = 12_000;
const words = (t: string) => t.toLowerCase().replace(/['’]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean);
/** The words so far start the greeting (at least three of them, or all of a shorter greeting). */
export function startsGreeting(text: string, greeting: string): boolean {
  const t = words(text);
  const g = words(greeting);
  const n = Math.min(3, g.length);
  return g.length > 0 && t.length >= n && t.slice(0, g.length).every((w, i) => w === g[i]);
}
/**
 * He goes quiet or his microphone stops (his call_dab66f00, 27 Nov: "when the screen goes out of focus the microphone
 * stops, so I end up talking to myself"; the voice should speak up quickly): after the console's checkInS of his silence, once the voice
 * has finished, it checks in once; when the phone stops the microphone it says so at once. The console holds the same words
 * (voice.ts STILL_WITH_ME_RULE). On ElevenLabs the page says the check-in too (elevenTick), once per silence: the agent's
 * own turn timeout woke it every few seconds and it checked in twice in one 40 s silence, so
 * anything else it starts saying in that same silence is kept silent and off the screen until he speaks.
 */
export const STILL_WITH_ME_LINE = "Are you still with me?";
export const MIC_LOST_LINE = "I can't hear you any more. Are you still with me?";
/** the same two lines on a Spanish call. */
export const STILL_WITH_ME_LINE_ES = "¿Sigues conmigo?";
export const MIC_LOST_LINE_ES = "Ya no te oigo. ¿Sigues conmigo?";
/**
 * His call c3de5b06 (29 Nov): "you interrupt me to ask me if I'm there while I'm literally talking". ElevenLabs
 * sends his words only when his turn ends, so a 20-second sentence looked like 20 seconds of silence and the page checked
 * in over him. His silence is now measured on his microphone: its level at or above this (0..1, about -43 dB) is his voice,
 * and the check-in waits for checkInS of quiet on the microphone too. The line's own speech score (vad_score) counts as well.
 */
export const SPEECH_LEVEL = 0.35;
/**
 * He spoke last, so the voice owes him a reply: the check-in waits this long instead of checkInS. A long turn of his takes
 * the line a few seconds to close; at 5 s the check-in landed on his question and the voice said nothing (a TEST call of
 * 29 Nov, after his call_edd801b7: "you never reply to it, even if I end up with a question mark").
 */
export const OWED_REPLY_MS = 15_000;
/** the line's speech score (0..1) at or above which he is speaking. */
export const SPEECH_VAD = 0.5;
/** how often the page reads his microphone for speech. */
export const SPEECH_SAMPLE_MS = 200;
/**
 * The call's language follows his word (his call c3de5b06: "let's talk in English, bro" ... "why do you switch to Spanish,
 * bro?"). What he asks for ("in English", "en español") switches it at once; his first line in the other language does too.
 * Then it stays for the whole call: the check-in, the clock's lines and the agent all speak it.
 */
export function askedLang(text: string): CallLang | undefined {
  const t = text.toLowerCase();
  // his call_f096e9a9: "let's switch back to English" was missed, so the check-in stayed Spanish ("¿Sigues conmigo?")
  const verb = String.raw`(?:in|speak|talk|use|(?:switch|change|go|come|get)(?:\s+back)?\s+to|back\s+(?:in|to))`;
  if (new RegExp(String.raw`\b${verb}\s+(?:in\s+)?english\b|\benglish(?:,)?\s+(?:please|now|again)\b|\ben ingl[eé]s\b|\bhabla(?:me|r)? (?:en )?ingl[eé]s\b`).test(t)) return "en";
  if (new RegExp(String.raw`\b${verb}\s+(?:in\s+)?spanish\b|\bspanish(?:,)?\s+(?:please|now|again)\b|\ben (?:espa[ñn]ol|castellano)\b|\bhabla(?:me|r)? (?:en )?(?:espa[ñn]ol|castellano)\b`).test(t)) return "es";
  return undefined;
}
const EN_WORDS = new Set("the and i you to is it that we so but just what my me this have do can are was not like don't i'm let's think want".split(" "));
const ES_WORDS = new Set("el la los las que y yo tú es en un una no lo me te pero por para con como está qué sí eso esto quiero creo vale bueno".split(" "));
/** the language of one of his lines, when it is plain (four words or more, and clearly more of one language's small words). */
export function lineLang(text: string): CallLang | undefined {
  const w = text.toLowerCase().replace(/[^\p{L}'’ ]+/gu, " ").replace(/’/g, "'").split(/\s+/).filter(Boolean);
  if (w.length < 4) return undefined;
  const en = w.filter((x) => EN_WORDS.has(x)).length;
  const es = w.filter((x) => ES_WORDS.has(x)).length;
  if (en >= 2 && en >= 2 * es) return "en";
  if (es >= 2 && es >= 2 * en) return "es";
  return undefined;
}
/** the note that tells the agent the call's language now, for the rest of the call. */
export const langNote = (l: CallLang) =>
  l === "en"
    ? "He asked for English. From now on speak only English, every line, for the rest of this call, even where your instructions or notes are in Spanish. Never switch back unless he asks."
    : "Ha pedido español. A partir de ahora habla solo en español, cada frase, hasta el final de la llamada, aunque las instrucciones o las notas estén en inglés. No vuelvas al inglés salvo que él lo pida.";
export const MIC_LOST_NOTE = "His microphone just stopped (his phone turned the screen off or hid the page): he cannot be heard now.";
export const MIC_BACK_NOTE = "His microphone is back: he can be heard again.";
/**: the note that makes the voice say its idle warning (the words live in the session instructions). */
export const QUIET_NUDGE = "The line has been quiet. Say your quiet warning now, word for word, nothing else.";
/** ElevenLabs: what the page asked the agent to say counts as said once it has been quiet this long (a pause between its sentences is not the end). */
export const EL_ALLOW_AFTER_MS = 1_500;
/** After the idle warning, a voice still talking gets this long before the line closes anyway. */
export const QUIET_GRACE_MS = 15_000;
/** after hang_up the goodbye gets this long to play before the line closes anyway. */
export const BYE_MAX_MS = 8_000;

/** listen mode (call_bfdb5e0f): the tool the voice calls when he wants to give feedback, and every word it says in it. */
export const LISTEN_TOOL = "listen_for_feedback";
/** the tools the console answers itself (POST …/calls/:cid/tool): the inbox walk. */
/**
 * the voice says it hands him back to the desk (his call_f096e9a9: "Handing you back to the desk now", "I'm the desk again")
 * while someone else is on his screen. If no switch_to follows within BACK_SWITCH_WAIT_MS and he asked for the desk himself,
 * the page makes that switch itself, so the name on his screen and the package in the call follow the switch back too;
 * when he never asked (call_d3408c26: the voice only offered it), the line stays and the voice is told so.
 */
export const BACK_TO_DESK = /\b(?:back to the (?:team )?desk|hand(?:ing)? you back|i'?m the (?:team )?desk(?: manager)? again|(?:te )?devuelvo al (?:team )?desk|vuelvo al (?:team )?desk|soy (?:el )?(?:team )?desk otra vez)\b/i;
export const BACK_SWITCH_WAIT_MS = 4_000;
/** the briefer's lookups the console reads for it (POST …/calls/:cid/lookup): exact rows, read only. */
export const LOOKUP_TOOLS = ["tester_mails", "posts_by_day", "posts_board", "replies_and_dms", "site_views"];
/** his objectives changed on a call (POST …/calls/:cid/lookup): checked and read back, then written on his yes. */
export const CHANGE_TOOLS = ["propose_objective_change", "confirm_objective_change"];
export const CONSOLE_TOOLS = new Set(["next_card", "read_card", "press_card", "next_objective", "read_objective", "file_objective_words"]);
/** his short yes to a read-back ("yes", "yeah, file it"): not part of the words filed. */
const SHORT_YES = /^\s*(?:yes|yeah|yep|sure|ok(?:ay)?|s[ií]|vale|claro|do it|go ahead|file it|please)\b[\s\w,.!']{0,24}$/i;
export const LISTEN_START_LINE = "I'm listening. Take your time, and say done when you're finished.";
/**
 * a few very
 * short acknowledgements in turn, only after a real pause and at most one per LISTEN_ACK_GAP_MS; otherwise the voice waits.
 */
export const LISTEN_ACKS = ["Mm-hm.", "Got it.", "Go on.", "Okay."];
/** After one of his turns, this much more silence before an acknowledgement (he is often only drawing breath). */
export const LISTEN_ACK_WAIT_MS = 2_000;
/** At most one acknowledgement in this long: between them the voice stays quiet. */
export const LISTEN_ACK_GAP_MS = 15_000;
/** A fixed line that runs this many words past its own is an ad-lib: cancelled and its audio cleared. */
export const FIXED_SLACK_WORDS = 3;
export const LISTEN_STILL_LINE = "Still with you, say done when finished.";
export const LISTEN_SEND_LINE = "Got it. Sending all of it to the desk now.";
export const LISTEN_EMPTY_LINE = "Nothing to send yet. Back to normal; ask me anything.";
export const LISTEN_QUIET_S = 180;
export const LISTEN_WARN_S = 60;
/** A longer pause ends one of his turns in listen mode, so a breath mid-sentence is not a turn. */
export const LISTEN_SILENCE_MS = 1200;
/**
 * The session's turn detection when the console sends none (voice.ts sessionConfig). Semantic, low eagerness
 * (his call_a3e08f34: "Can you not interrupt me? ... If I speak, you listen, please, always. Don't speak over me, ever"):
 * the voice answers when he has finished his thought, not at the first 600 ms pause.
 */
export const NORMAL_TURN = { type: "semantic_vad", eagerness: "low", create_response: true, interrupt_response: true };
/** listen mode's own turn detection: no automatic replies, a longer pause per turn (semantic_vad has no silence setting). */
export const LISTEN_TURN = { type: "server_vad", silence_duration_ms: LISTEN_SILENCE_MS, create_response: false, interrupt_response: true };
/** A desk answer or note waits until he has been quiet this long, so nothing is said into his breath. */
export const HOLD_AFTER_HIM_MS = 1_500;
/**
 * He wants to give feedback or not be interrupted: listen mode on at once, by the console itself (it no longer waits for the
 * voice to call listen_for_feedback; on call_a3e08f34 "just pass the feedback, please don't interrupt me" got a reply).
 */
export const FEEDBACK_CUE = /\b(?:(?:i (?:want|would like|'d like|need) to |let me |can i |i'm going to |i'll )give (?:you )?(?:some |my )?feedback|feedback time|just listen|listen to me|(?:don'?t|do not|stop|never) (?:interrupt(?:ing)?|talk(?:ing)? over|speak(?:ing)? over)(?: me)?|let me finish|quiero darte (?:un )?feedback|no me interrumpas|esc[uú]chame)\b/i;
/** After his line on a card, this long without a press before the console checks whether it was his yes. */
export const YES_PROBE_MS = 2_500;
/** After a press, at most this long waiting for its commit before the voice says it is still saving. */
export const LANDING_WAIT_MS = 20_000;
/** A press still saving is followed this long; the voice tells him when it lands. */
export const LANDING_FOLLOW_MS = 10 * 60_000;
const COMMIT_IN = /\blanded ([0-9a-f]{7,40})\b/;
/** what the voice is told after a press: "pressed, it landed" only with the commit; still saving says so. */
export function pressNote(result: string): string {
  if (result.startsWith("not pressed")) return "It did not go through: tell him in one line and offer to pass it to the desk.";
  if (COMMIT_IN.test(result)) return "Pressed and landed: its commit is in the repo. Say plainly: pressed, it landed. Then offer the next card.";
  return "Pressed and saved, but its commit is not in the repo yet. Say exactly: \"Pressed, it's still saving. I'll tell you when it lands.\" Never say it landed. Then offer the next card.";
}
/** He is done: his turn ends with "done" / "finished" (alone, or as the last sentence), optionally "thanks". */
export const LISTEN_DONE = /(?:^|[.!?,;]\s*)(?:(?:ok(?:ay)?|right|so|and|that's it|that is it|that's all|that is all|vale|bueno)[,.]?\s*)*(?:(?:i'm|im|i am)\s+|(?:he|ya he)\s+)?(?:all\s+)?(?:done|finished|terminado|acabado|listo|ya está)[.!]*(?:\s*,?\s*(?:thanks|thank you|gracias)[.!]*)?\s*$/i;
/** He asks the voice to say more (read back, expand): the one time it says more than the acknowledgement. */
export const LISTEN_EXPAND = /\b(?:expand|say more|tell me more|read (?:it|that|them|this|everything|my \w+) back|repeat (?:it|that|them|back)|what (?:have|did) you (?:got|get|noted|heard)|what do you have so far)\b/i;
/** He ends the call from listen mode: his words go first, then the goodbye. */
const ownerWord = ownerName().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const LISTEN_BYE = new RegExp(`(?:^|[.!?,;]\\s*)(?:(?:ok(?:ay)?|right|so|thanks|thank you)[,.]?\\s*)*(?:bye|goodbye|bye-bye|hang up|adiós|cuelga)[.!]*(?:\\s*,?\\s*(?:${ownerWord}|thanks|thank you)[.!]*)?\\s*$`, "i");
const sayExactly = (line: string) => `Say exactly "${line}" and nothing else.`;

const iso = () => new Date().toISOString();
/** A line the voice says word for word. `oob`: out of band, with no conversation in front of it (nothing to answer). */
interface Speak {
  instructions: string;
  line?: string;
  oob?: boolean;
}

const busyPhase = (p: Phase) => p === "starting" || p === "connecting" || p === "live" || p === "ending";

export class CallEngine {
  private v: EngineView = { phase: "idle", muted: false, hearing: "", speaking: "", lines: [], costUsd: 0, elapsedS: 0, deskWaiting: 0 };
  private pc?: RTCPeerConnection;
  private dc?: RTCDataChannel;
  private mic?: MediaStream;
  private lock?: { release(): Promise<void> };
  private timers: ReturnType<typeof setInterval>[] = [];
  private startedAt = 0;
  private lastActivity = 0;
  private limits?: Limits;
  private warned = false;
  /** the call's language (picked on the call screen when it started): the time-left words are said in it. */
  private lang: CallLang = "en";
  /** the ElevenLabs agent is talking now (its mode). */
  private elevenSpeaking = false;
  /** ElevenLabs: the page asked the agent to speak (the check-in, the clock, a tool's answer); cleared once it is quiet again. */
  private elAllow = false;
  /** ElevenLabs: when the agent last went quiet. */
  private elQuietAt = 0;
  /** ElevenLabs: a repeat in a silence it already checked in on is being kept silent. */
  private elHush = false;
  /** ElevenLabs: the agent has said something on this call (its greeting): before that his silence is not a silence yet. */
  private elHeard = false;
  /** ElevenLabs: tools still working (a desk question): no check-in while it waits on one. */
  private elTools = 0;
  /** the time left, to be said out loud as soon as nobody is talking. */
  private timeLine?: string;
  private responding = false;
  private userSpeaking = false;
  /** The voice's audio is playing on the owner's side (output_audio_buffer.started … stopped). */
  private playing = false;
  /** The current response has spoken words (a goodbye before hang_up). */
  private spoke = false;
  /** When the idle warning was given; his voice (or a desk answer) after it cancels the hang-up. */
  private quietWarnAt?: number;
  private lastOwnerAt = 0;
  /** the voice checked in on this silence ("Are you still with me?"); his voice starts a new one. */
  private checkedIn = false;
  /** ElevenLabs: when his microphone last carried his voice (measured, before his words arrive): no check-in over him. */
  private heardAt = 0;
  /** his first line of the call has come (it may set the call's language). */
  private ownerSpoke = false;
  /** his plain lines in a row in the other language than the call's (two switch it: he speaks it now). */
  private otherLines = 0;
  /** when the voice last said it hands him back to the desk, and when switch_to last ran (BACK_TO_DESK). */
  private backSaidAt = 0;
  private switchedAt = 0;
  private onDesk = false;
  private switchTool?: (a: Record<string, unknown>) => Promise<string>;
  /** the microphone track watched for the phone stopping it, and the undo of its listeners. */
  private unwatchMic?: () => void;
  /** hang_up was called: the line closes when the goodbye has played. */
  private byeAt?: number;
  private nudges: { text: string; instructions?: string; toolChoice?: "none" }[] = [];
  private pendingCalls: { call_id: string; name: string; arguments: string }[] = [];
  private asks = new Set<string>();
  /** Index in lines of the first of the owner's words not yet sent to the desk with a question. */
  private wordsFrom = 0;
  /** listen mode. `held` = his words since it began; `pre` = turns he started before it (not feedback). */
  private listen?: { since: number; held: { text: string; line: number }[]; warned: boolean; pre: Set<string>; ackDue?: number; lastAck?: number; acks: number };
  /** Turns he started whose transcription has not come yet (item ids). */
  private pendingItems = new Set<string>();
  private turnDetection: Record<string, unknown> = NORMAL_TURN;
  /** the wait between two looks at the press log (tests move their clock instead). */
  pause = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));
  /** his last line on a card, until a press or the console's yes check. */
  private yesProbe?: { cardId: string; text: string; at: number };
  /** A listen-mode line asked for while a response runs: said when it ends (a second response.create would be refused). */
  private queuedSpeak?: Speak;
  /** the word count of the fixed line the next response / the running response must say (ad-lib guard). */
  private fixedNext?: number;
  private fixedNow?: number;
  /** the greeting line, its response and items; `done` once it has played (turn-taking back to normal). */
  private greeting?: string;
  private greet?: { at: number; respId?: string; respDone: boolean; item?: string; done: boolean };
  /** Items whose words are a second greeting: cancelled, not shown, not in the transcript. */
  private dropped = new Set<string>();
  /** The words so far of each item the voice is saying (to catch a second greeting early). */
  private saying = new Map<string, string>();
  /** The held feedback on its way to the desk: the hang-up waits for it, so the transcript knows it was sent. */
  private sending?: Promise<string | undefined>;
  /** the page is hidden (phone locked, app switched) since this time. */
  private away?: number;
  /** the line closed while away (reason, when): reconnect on return. */
  private droppedAway?: { reason: string; at: number; since: number };
  private unsession?: () => void;
  /** his microphone's loudness meter (an analyser on the stream the call uses). */
  private micLevel?: { read(): number; close(): void };
  /** the ElevenLabs line, when the console put this call on ElevenLabs Agents. */
  private el?: import("./elevenSession").ElevenLine;
  private listeners = new Set<(v: EngineView) => void>();

  constructor(
    private api: VoiceApi,
    private media: Media,
    private clock: { now: () => number; every: (fn: () => void, ms: number) => ReturnType<typeof setInterval>; stop: (t: ReturnType<typeof setInterval>) => void } = {
      now: () => Date.now(),
      every: (fn, ms) => setInterval(fn, ms),
      stop: (t) => clearInterval(t),
    },
  ) {}

  view(): EngineView {
    return this.v;
  }
  subscribe(fn: (v: EngineView) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private set(p: Partial<EngineView>) {
    this.v = { ...this.v, ...p };
    for (const l of this.listeners) l(this.v);
  }
  private line(who: Line["who"], text: string) {
    const t = text.trim();
    if (t) this.set({ lines: [...this.v.lines, { who, text: t, at: iso() }] });
  }

  /** the section the next call starts with (kept for a reconnect of that call; cleared by a plain start). */
  private focus?: CallFocus;
  /** a whole-inbox call's hands (the page presses and files with them); a section call uses its focus first. */
  hands?: CallHands;
  /** index in lines where the objective he is on was reached: his words about it are the owner lines after it. */
  private objectiveFrom = 0;
  /** start a call holding one inbox section's cards (its phone button). */
  startFocused(focus: CallFocus): Promise<void> {
    if (this.v.phase === "starting" || this.v.phase === "connecting" || this.v.phase === "live") return Promise.resolve();
    this.focus = focus;
    return this.start({ focused: true });
  }

  async start(o: { notice?: string; resumed?: boolean; focused?: boolean; greeting?: string; resume?: CallResume } = {}): Promise<void> {
    if (this.v.phase === "starting" || this.v.phase === "connecting" || this.v.phase === "live") return;
    if (!o.focused && !o.resumed) this.focus = undefined;
    this.set({ onCard: undefined });
    this.droppedAway = this.away = undefined;
    this.set({ phase: "starting", error: undefined, warn: undefined, endReason: undefined, lines: [], hearing: "", speaking: "", costUsd: 0, elapsedS: 0, callId: undefined, deskWaiting: 0, notice: o.notice, speaker: undefined, speakerPerson: undefined, speakerFace: undefined });
    try {
      // Microphone first: a refused permission costs nothing (no key minted, no call row).
      this.mic = await this.media.microphone();
      this.watchMic(this.mic);
      await this.endUnended();
      const s = this.focus ? await this.api.start({ section: this.focus.section, cards: this.focus.cards }, o.resume) : await this.api.start(undefined, o.resume);
      this.limits = s.limits;
      this.warned = false;
      this.timeLine = undefined;
      this.lang = getCallLang();
      this.turnDetection = s.turnDetection ?? NORMAL_TURN;
      const es = this.lang === "es";
      const resumeLine = o.resume?.reason === "limit" ? (es ? LIMIT_GREETING_ES : LIMIT_GREETING) : es ? RESUME_GREETING_ES : RESUME_GREETING;
      this.greeting = o.resume ? resumeLine : (o.greeting ?? (o.resumed ? RESUME_GREETING : s.greeting?.trim() || undefined));
      this.set({ callId: s.call.id, phase: "connecting" });
      if (s.provider === "elevenlabs" && s.signedUrl) return await this.startEleven(s);
      const pc = (this.pc = this.media.peer());
      pc.ontrack = (e) => this.media.play(e.streams[0]);
      for (const t of this.mic.getAudioTracks()) pc.addTrack(t, this.mic);
      const dc = (this.dc = pc.createDataChannel("oai-events"));
      dc.onmessage = (e) => this.onEvent(e.data);
      dc.onopen = () => this.onOpen();
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed" || pc.connectionState === "disconnected") void this.hangup("line_dropped");
      };
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const answer = await this.media.exchange(offer.sdp ?? "", s.clientSecret, s.model);
      await pc.setRemoteDescription({ type: "answer", sdp: answer });
      this.lock = (await this.media.wakeLock?.().catch(() => undefined)) ?? undefined;
      this.unsession = this.media.session?.({ hangup: () => void this.hangup("hangup"), toggleMute: () => this.setMuted(!this.v.muted) }) ?? undefined;
    } catch (e) {
      const msg = (e as Error).message || String(e);
      const noCredit = NO_CREDIT.test(msg);
      this.cleanupMedia();
      if (this.v.callId) await this.api.end(this.v.callId, { reason: noCredit ? "no_credit" : "failed", transcript: this.v.lines }).catch(() => undefined);
      this.set({ phase: "failed", error: noCredit ? NO_CREDIT_TEXT : msg });
    }
  }

  private onOpen() {
    this.startedAt = this.lastActivity = this.clock.now();
    this.set({ phase: "live" });
    if (this.greeting) {
      // the greeting is this page's one response, its words fixed. Until it has played nothing cuts it or answers
      // over it: no turn detection at all (call_e7c957e4: with replies and interruptions off, noise still cleared it at
      // 0.8 s, because a speech start clears audio still playing), and what the microphone heard meanwhile is dropped.
      // over it (noise at the start of call_3a1918ff / call_7415c108); his words meanwhile are answered after it.
      this.setTurns(null);
      this.greet = { at: this.clock.now(), respDone: false, done: false };
      this.fixedNext = words(this.greeting).length;
      this.send({ type: "response.create", response: { instructions: greetingInstructions(this.greeting), tool_choice: "none" } });
    } else {
      // Older consoles: the voice speaks first with the line from its session instructions.
      this.send({ type: "conversation.item.create", item: { type: "message", role: "system", content: [{ type: "input_text", text: OPENING_NUDGE }] } });
      // No tool on this turn: on call_d73ab8f9 the voice ran quick status before it said what it is.
      this.send({ type: "response.create", response: { tool_choice: "none" } });
    }
    this.responding = true;
    this.timers.push(this.clock.every(() => this.tick(), 1000));
    this.timers.push(this.clock.every(() => void this.beat(), BEAT_MS));
  }

  private tick() {
    if (this.v.phase !== "live" || !this.limits) return;
    const now = this.clock.now();
    const elapsedS = Math.floor((now - this.startedAt) / 1000);
    this.set({ elapsedS });
    if (this.greet && !this.greet.done && now - this.greet.at >= GREETING_MAX_MS) this.greeted();
    if (elapsedS >= this.limits.callMaxMin * 60) return void this.hangup("call_limit");
    this.timeLeftDue(elapsedS);
    if (this.byeAt !== undefined) {
      if ((!this.responding && !this.playing) || now - this.byeAt >= BYE_MAX_MS) void this.hangup("bye");
      return;
    }
    // the time left is said by voice, in listen mode too, never over him (he may not be looking at the screen).
    if (this.timeLine && !this.responding && !this.userSpeaking && now - this.lastOwnerAt >= HOLD_AFTER_HIM_MS) {
      const l = this.timeLine;
      this.timeLine = undefined;
      this.quietWarnAt = undefined;
      this.lastActivity = now;
      this.speak(l, undefined, true);
    }
    if (this.nudges.length && !this.responding) this.flush();
    if (this.yesProbe && !this.responding && !this.userSpeaking && !this.listen && now - this.yesProbe.at >= YES_PROBE_MS) {
      const p = this.yesProbe;
      this.yesProbe = undefined;
      void this.probeYes(p);
    }
    // He has gone quiet (or the phone stopped his microphone): the voice checks in once, within seconds, also while the page
    // is hidden, so he never talks on to a line that cannot hear him.
    const checkInMs = (this.limits.checkInS ?? 0) * 1000;
    if (checkInMs > 0 && !this.listen && !this.checkedIn && this.greet?.done !== false && this.quietWarnAt === undefined && !this.nudges.length && !this.userSpeaking && !this.responding && !this.playing && now - this.lastActivity >= checkInMs) {
      this.checkedIn = true;
      this.line("tool", "still with me check");
      this.nudge("He has gone quiet.", sayExactly(this.lang === "es" ? STILL_WITH_ME_LINE_ES : STILL_WITH_ME_LINE), "none");
    }
    // the phone is locked; his silence is the lock. The quiet timers wait for the page to be back.
    if (this.away !== undefined) return;
    if (this.listen) {
      // Listen mode: he may pause to think. Only his own voice counts; one gentle check, then the line closes, his words sent.
      const quiet = this.userSpeaking ? 0 : now - Math.max(this.lastOwnerAt, this.listen.since);
      const limitMs = (this.limits.listenQuietS ?? LISTEN_QUIET_S) * 1000;
      if (quiet >= limitMs) return void this.hangup("quiet");
      const l = this.listen;
      if (l.ackDue !== undefined && now >= l.ackDue && !this.userSpeaking && !this.responding) {
        l.ackDue = undefined;
        l.lastAck = now;
        this.speak(LISTEN_ACKS[l.acks++ % LISTEN_ACKS.length], undefined, true);
      }
      if (!this.listen.warned && quiet >= limitMs - (this.limits.listenWarnS ?? LISTEN_WARN_S) * 1000) {
        this.listen.warned = true;
        this.line("tool", "listen mode: still with you");
        if (!this.responding) this.speak(LISTEN_STILL_LINE);
      }
      return;
    }
    const quietMs = this.limits.quietHangupS * 1000;
    const warnMs = (this.limits.quietWarnS ?? 10) * 1000;
    if (this.quietWarnAt !== undefined) {
      // The warning's own words are not activity: only the owner (or something new to say) keeps the call on.
      if (this.userSpeaking || this.lastOwnerAt > this.quietWarnAt) {
        this.quietWarnAt = undefined;
        this.lastActivity = now;
        return;
      }
      const since = now - this.quietWarnAt;
      if ((since >= warnMs && !this.responding && !this.playing) || since >= warnMs + QUIET_GRACE_MS) void this.hangup("quiet");
      return;
    }
    // Someone talking (the owner mid-sentence, the voice mid-answer) is never quiet, however long it lasts.
    if (this.userSpeaking || this.responding || this.playing) this.lastActivity = now;
    if (now - this.lastActivity >= quietMs) return void this.hangup("quiet");
    if (warnMs > 0 && now - this.lastActivity >= quietMs - warnMs) {
      this.quietWarnAt = now;
      this.line("tool", "quiet warning");
      this.nudge(QUIET_NUDGE, sayExactly(quietLine(warnMs / 1000, this.lang)), "none");
    }
  }

  private async beat() {
    const id = this.v.callId;
    if (!id || this.v.phase !== "live") return;
    const r = await this.api.beat(id).catch(() => undefined);
    if (!r) return;
    this.set({ costUsd: r.call.costUsd, monthUsd: r.monthUsd });
    if (r.stop) void this.hangup(r.stop);
  }

  setMuted(m: boolean) {
    this.el?.mute(m);
    for (const t of this.mic?.getAudioTracks() ?? []) t.enabled = !m;
    this.set({ muted: m });
  }

  private send(ev: unknown) {
    if (this.dc?.readyState === "open") this.dc.send(JSON.stringify(ev));
  }

  /** A system note for the model, then a response: queued while it talks or the owner talks, so nobody is cut off. */
  private nudge(text: string, instructions?: string, toolChoice?: "none") {
    // Anything new to say (a desk answer, the time limit) is activity: it cancels a pending idle hang-up.
    if (text !== QUIET_NUDGE && this.quietWarnAt !== undefined) {
      this.quietWarnAt = undefined;
      this.lastActivity = this.clock.now();
    }
    this.nudges.push({ text, instructions, toolChoice });
    this.flush();
  }
  private flush() {
    // Listen mode reads nothing out: desk answers and notes wait until he says "done".
    if (this.responding || this.userSpeaking || this.listen || this.v.phase !== "live") return;
    // never into his breath: a desk answer waits until he has been quiet HOLD_AFTER_HIM_MS (the tick tries again).
    if (this.nudges.length && this.lastOwnerAt && this.clock.now() - this.lastOwnerAt < HOLD_AFTER_HIM_MS) return;
    const n = this.nudges.shift();
    if (!n) return;
    this.send({ type: "conversation.item.create", item: { type: "message", role: "system", content: [{ type: "input_text", text: n.text }] } });
    const response = { ...(n.instructions ? { instructions: n.instructions } : {}), ...(n.toolChoice ? { tool_choice: n.toolChoice } : {}) };
    this.send({ type: "response.create", ...(Object.keys(response).length ? { response } : {}) });
    this.responding = true; // until response.created / response.done arrive
  }

  private onEvent(raw: string) {
    let ev: any;
    try {
      ev = JSON.parse(raw);
    } catch {
      return;
    }
    const now = this.clock.now();
    switch (ev.type) {
      case "input_audio_buffer.speech_started":
        this.userSpeaking = true;
        this.checkedIn = false;
        this.lastActivity = this.lastOwnerAt = now;
        if (ev.item_id) this.pendingItems.add(ev.item_id);
        if (this.listen) {
          this.listen.warned = false;
          this.listen.ackDue = undefined; // he goes on: no acknowledgement over him
        }
        break;
      case "input_audio_buffer.speech_stopped":
        this.userSpeaking = false;
        this.lastActivity = this.lastOwnerAt = now;
        this.flush();
        break;
      case "conversation.item.input_audio_transcription.delta":
        this.set({ hearing: this.v.hearing + (ev.delta ?? "") });
        break;
      case "conversation.item.input_audio_transcription.completed": {
        this.set({ hearing: "" });
        const pre = !!this.listen?.pre.has(ev.item_id);
        this.pendingItems.delete(ev.item_id);
        this.line("owner", ev.transcript ?? "");
        if (ev.usage && this.v.callId) void this.meter({ eventId: `tr-${ev.item_id}-${ev.content_index ?? 0}`, kind: "transcription", usage: ev.usage });
        const said = String(ev.transcript ?? "").trim();
        if (said) this.followLang(said);
        if (this.listen && !pre) this.heard(said);
        else if (!this.listen && said && FEEDBACK_CUE.test(said) && this.greet?.done !== false) this.listenNow(said);
        else if (!this.listen && said && this.v.onCard && this.api.tool) this.yesProbe = { cardId: this.v.onCard.id, text: said, at: now };
        break;
      }
      case "response.created":
        this.responding = true;
        this.spoke = false;
        if (this.greet && !this.greet.respId) this.greet.respId = ev.response?.id ?? "greeting";
        this.fixedNow = this.fixedNext;
        this.fixedNext = undefined;
        break;
      case "response.output_item.added": {
        const item = ev.item ?? {};
        if (item.type !== "message" || !item.id || !this.greet) break;
        if (this.isGreetingResponse(ev.response_id) && !this.greet.respDone) {
          // call_7415c108: one greeting response said the line twice, as two items. The first is the greeting; a second
          // is stopped at once (not cleared: that would cut the end of the first, still playing).
          if (!this.greet.item) this.greet.item = item.id;
          else this.drop(item.id, false);
        }
        break;
      }
      case "response.output_audio_transcript.delta": {
        if (ev.item_id && this.dropped.has(ev.item_id)) break;
        this.lastActivity = now;
        if (ev.item_id && this.greet && !this.greet.item && !this.greet.respDone) this.greet.item = ev.item_id;
        const later = !!(this.greeting && this.greet?.item && ev.item_id !== this.greet.item);
        if (ev.item_id && (later || this.fixedNow !== undefined)) {
          const so = (this.saying.get(ev.item_id) ?? "") + (ev.delta ?? "");
          this.saying.set(ev.item_id, so);
          // Any later item that starts with the greeting is a second greeting: cancelled, and its audio cleared unless
          // the greeting itself may still be playing.
          if (later && startsGreeting(so, this.greeting!)) {
            this.drop(ev.item_id, !!this.greet?.respDone);
            break;
          }
          // a fixed line (an acknowledgement, the greeting) that goes on past its words is an ad-lib.
          if (this.fixedNow !== undefined && words(so).length > this.fixedNow + FIXED_SLACK_WORDS) {
            this.drop(ev.item_id, true, "a fixed line ran on: stopped");
            break;
          }
        }
        this.spoke = true;
        this.set({ speaking: this.v.speaking + (ev.delta ?? "") });
        break;
      }
      case "response.output_audio_transcript.done":
        if (ev.item_id) this.saying.delete(ev.item_id);
        if (ev.item_id && this.dropped.has(ev.item_id)) break;
        this.lastActivity = now;
        this.set({ speaking: "" });
        this.line("voice", ev.transcript ?? "");
        break;
      case "output_audio_buffer.started":
        this.playing = true;
        this.lastActivity = now;
        break;
      case "output_audio_buffer.stopped":
      case "output_audio_buffer.cleared":
        this.playing = false;
        this.lastActivity = now;
        // The greeting is over when its audio has played out (a clear is never the greeting's end).
        if (ev.type === "output_audio_buffer.stopped" && this.greet?.respDone && !this.greet.done) {
          this.greeted();
          if (!this.responding) this.flush();
        }
        break;
      case "response.function_call_arguments.done":
        this.pendingCalls.push({ call_id: ev.call_id, name: ev.name, arguments: ev.arguments ?? "{}" });
        break;
      case "response.done": {
        this.responding = false;
        this.lastActivity = now;
        this.fixedNow = undefined;
        const r = ev.response ?? {};
        if (this.greet && !this.greet.respDone && this.isGreetingResponse(r.id)) {
          this.greet.respDone = true;
          // Normal turn-taking comes back when the greeting has been heard (its audio stops), or now if none is playing.
          if (!this.playing) this.greeted();
        }
        if (r.usage && this.v.callId) void this.meter({ eventId: r.id ?? `resp-${now}`, kind: "response", usage: r.usage });
        const calls = this.pendingCalls.splice(0);
        if (calls.some((c) => c.name === "press_card")) this.yesProbe = undefined;
        const bye = calls.find((c) => c.name === "hang_up");
        if (this.queuedSpeak !== undefined && !bye && !calls.length) {
          const q = this.queuedSpeak;
          this.queuedSpeak = undefined;
          this.say(q);
        } else if (bye) this.byeRequested(bye, r.status === "cancelled" ? false : this.spoke);
        else if (calls.length) void this.runTools(calls, r.status !== "cancelled" && this.spoke);
        else this.flush();
        break;
      }
      case "error":
        // Cancelling a second greeting just as its response ended: nothing to cancel, nothing wrong.
        if (ev.error?.code === "response_cancel_not_active") break;
        // A refused client event (e.g. response.create while one runs) is not fatal; show it and go on.
        this.set({ warn: String(ev.error?.message ?? "voice error").slice(0, 200) });
        this.responding = false;
        if (this.queuedSpeak !== undefined) {
          const q = this.queuedSpeak;
          this.queuedSpeak = undefined;
          this.say(q);
        }
        this.flush();
        break;
    }
  }

  private async meter(ev: { eventId: string; kind: "response" | "transcription"; usage: unknown }) {
    const id = this.v.callId;
    if (!id) return;
    const r = await this.api.usage(id, ev).catch(() => undefined);
    if (!r) return;
    this.set({ costUsd: r.call.costUsd, monthUsd: r.monthUsd });
    if (r.stop && this.v.phase === "live") void this.hangup(r.stop);
  }

  private async runTools(calls: { call_id: string; name: string; arguments: string }[], spoke = false) {
    const id = this.v.callId!;
    let listening = false;
    for (const c of calls) {
      let output: unknown;
      try {
        if (c.name === "quick_status") {
          this.line("tool", "quick status");
          output = (await this.api.status(id)).text;
        } else if (c.name === "ask_the_desk" && this.listen) {
          // listen mode holds his words: nothing goes to the desk until he says done.
          output = { status: "held", note: "Listen mode is on: his words are held and go to the desk in one go when he says done. Say nothing." };
        } else if (c.name === "ask_the_desk") {
          const a = JSON.parse(c.arguments || "{}") as { request?: string; confirmed?: boolean };
          const req = String(a.request ?? "").trim();
          // His own words since the last question go with it, so the desk reads what he said, not only the voice's summary.
          const from = this.wordsFrom;
          const words = this.v.lines.slice(from).filter((l) => l.who === "owner").map((l) => l.text).join(" ");
          this.wordsFrom = this.v.lines.length;
          let r: { askId: string };
          try {
            r = await this.api.ask(id, req, !!a.confirmed, words);
          } catch (e) {
            this.wordsFrom = from;
            this.line("tool", `asked the desk (not delivered): ${req}`);
            throw e;
          }
          this.line("tool", `asked the desk (${r.askId}): ${req}`);
          this.follow(r.askId, req);
          output = { status: "working", askId: r.askId, note: HANDOFF_NOTE };
        } else if (c.name === LISTEN_TOOL) {
          listening = this.startListening();
          output = { status: "listening", note: "Listen mode is on: the console holds his words and sends them in one go when he says done. Say nothing else now." };
        } else if (CONSOLE_TOOLS.has(c.name) && this.api.tool) {
          // the inbox walk; the console keeps which card he is on.
          const args = JSON.parse(c.arguments || "{}") as Record<string, unknown>;
          const r = (await this.api.tool(id, c.name, args)) as {
            place?: string;
            id?: string;
            title?: string;
            link?: { label: string; url: string };
            objective?: string;
            press?: { id: string; kind: string; button: string; words?: string; title?: string; milestoneId?: string };
            file?: { id: string; name: string; words: string };
          };
          const isObjective = c.name.endsWith("_objective") || c.name === "file_objective_words";
          if (isObjective && r?.objective) this.objectiveFrom = this.v.lines.length;
          // the objective it reads opens on his screen (the desk's whole-inbox call; a section's call stays put)
          if (isObjective && r?.objective && r.id && !this.focus) void this.openOnScreen({ page: "objective", id: r.id, ...(r.title ? { name: r.title } : {}) });
          if (r?.id && !isObjective) {
            // the card he is on shows on his screen, with its evidence, while the voice talks about it.
            const card = this.focus?.cards.find((x) => x.id === r.id) as { title?: string; link?: { label: string; url: string } } | undefined;
            const title = card?.title ?? r.title;
            const link = card?.link ?? r.link;
            this.set({ onCard: { id: r.id, place: r.place ?? "", ...(title ? { title } : {}), ...(link ? { link } : {}) } });
            try {
              (this.focus?.show ?? this.hands?.show)?.(r.id);
            } catch {
              /* the page is gone: the widget still shows the card */
            }
          }
          if (r?.file) {
            // the console checked his yes; the page files his own words (the captions since the objective came up).
            const said = this.v.lines.slice(this.objectiveFrom).filter((l) => l.who === "owner").map((l) => l.text.trim()).filter(Boolean);
            while (said.length > 1 && SHORT_YES.test(said[said.length - 1])) said.pop();
            const words = said.join(" ").trim() || r.file.words;
            let done: string;
            try {
              done = this.hands?.file ? await this.hands.file({ ...r.file, words }) : "not filed: this page cannot file it";
            } catch (e) {
              done = `not filed: ${(e as Error).message}`;
            }
            this.line("tool", `filed his words on ${r.place ?? "the objective"}: ${done}`);
            output = { ...r, file: { ...r.file, words }, result: done, note: done.startsWith("not filed") ? "It did not go through: tell him in one line and offer to pass it to the desk." : `Filed. Say "Filed on ${r.file.name}." and nothing more, then offer the next objective.` };
          } else if (r?.press) {
            // the console checked his yes and the button; the page presses it as his own button would.
            const press = this.focus?.press ?? this.hands?.press;
            let done: string;
            try {
              done = press ? await press(r.press) : "not pressed: this page cannot press it";
            } catch (e) {
              done = `not pressed: ${(e as Error).message}`;
            }
            const failed = done.startsWith("not pressed");
            const land = failed ? undefined : await this.landing(r.press.id, done);
            const result = land?.state === "landed" ? `${done}, landed ${land.sha}` : land?.state === "failed" ? `not pressed: ${land.reason ?? "it could not land"}` : land ? `${done}, still saving` : done;
            this.line("tool", `pressed ${r.press.button} on ${r.place ?? "the card"}: ${result}`);
            output = { ...r, result, note: pressNote(result) };
            if (land?.state === "landing") this.followLanding(r.press.id, r.press.button, r.place ?? "the card");
          } else {
            this.line("tool", `${c.name.replace("_", " ")}${r?.place ? `: ${r.place}` : ""}`);
            output = r;
          }
        } else output = { error: `unknown tool ${c.name}` };
      } catch (e) {
        output = { error: `the console did not answer: ${(e as Error).message}` };
      }
      this.send({ type: "conversation.item.create", item: { type: "function_call_output", call_id: c.call_id, output: typeof output === "string" ? output : JSON.stringify(output) } });
    }
    if (listening) return this.speak(LISTEN_START_LINE);
    // the desk got it; if the voice already said its line, or he is talking, no turn of its own.
    if (calls.every((c) => c.name === "ask_the_desk") && (spoke || this.userSpeaking)) {
      return this.flush();
    }
    this.send({ type: "response.create" });
    this.responding = true;
  }

  /** the console's yes check on his line on a card: a yes the voice did not press is pressed now. */
  private async probeYes(p: { cardId: string; text: string }) {
    const id = this.v.callId;
    if (!id || !this.api.tool || this.v.phase !== "live") return;
    const r = (await this.api.tool(id, "yes_check", { cardId: p.cardId, words: p.text }).catch(() => undefined)) as { place?: string; button?: string; note?: string } | undefined;
    if (!r?.note) return;
    this.line("tool", `his yes on ${r.place ?? "the card"}: press ${r.button}`);
    this.nudge(r.note);
  }

  /** where a press is, from the press log: its commit within LANDING_WAIT_MS, or still saving, or failed. */
  private async landing(cardId: string, done: string): Promise<{ state: "landed" | "landing" | "failed"; sha?: string; reason?: string }> {
    const sha = COMMIT_IN.exec(done)?.[1];
    if (sha) return { state: "landed", sha: sha.slice(0, 9) };
    const id = this.v.callId;
    if (!id || !this.api.tool) return { state: "landing" };
    const since = new Date(this.clock.now() - 5 * 60_000).toISOString();
    const t0 = this.clock.now();
    for (let i = 0; ; i++) {
      const r = (await this.api.tool(id, "press_landing", { cardId, since }).catch(() => undefined)) as { state?: string; sha?: string; reason?: string } | undefined;
      if (r?.state === "landed" && r.sha) return { state: "landed", sha: r.sha };
      if (r?.state === "failed") return { state: "failed", ...(r.reason ? { reason: r.reason } : {}) };
      if (!r?.state || this.clock.now() - t0 >= LANDING_WAIT_MS || i >= 40 || this.v.phase !== "live") return { state: "landing" };
      await this.pause(1_000);
    }
  }

  /** a press still saving: followed until its commit shows, then he is told in a few words (never before). */
  private followLanding(cardId: string, button: string, place: string) {
    const id = this.v.callId;
    if (!id || !this.api.tool) return;
    const since = new Date(this.clock.now() - 5 * 60_000).toISOString();
    const t0 = this.clock.now();
    let busy = false;
    const t = this.clock.every(async () => {
      if (busy) return;
      if (this.v.phase !== "live" || this.clock.now() - t0 > LANDING_FOLLOW_MS) return this.clock.stop(t);
      busy = true;
      const r = (await this.api.tool!(id, "press_landing", { cardId, since }).catch(() => undefined)) as { state?: string; sha?: string; reason?: string } | undefined;
      busy = false;
      if (r?.state === "landed" && r.sha) {
        this.clock.stop(t);
        this.line("tool", `landed ${r.sha}: ${button} on ${place}`);
        this.nudge(`The press of "${button}" on ${place} has landed now: its commit is in the repo. Tell him in one short line: "${button} landed." Nothing else.`, undefined, "none");
      } else if (r?.state === "failed") {
        this.clock.stop(t);
        this.line("tool", `not landed: ${button} on ${place}: ${r.reason ?? "failed"}`);
        this.nudge(`The press of "${button}" on ${place} did not land (${r.reason ?? "failed"}). Tell him in one line and offer to pass it to the desk.`, undefined, "none");
      }
    }, 5_000);
    this.timers.push(t);
  }

  /** he wants to give feedback or not be interrupted: the voice stops, listen mode on, his line is the first part held. */
  private listenNow(said: string) {
    if (this.responding) {
      this.send({ type: "response.cancel" });
      this.send({ type: "output_audio_buffer.clear" });
    }
    this.yesProbe = undefined;
    this.startListening();
    this.listen!.held.push({ text: said, line: this.v.lines.length - 1 });
    this.speak(LISTEN_START_LINE);
  }

  /** the greeting response is the first one of the call (no automatic replies until it has played). */
  private isGreetingResponse(id: string | undefined): boolean {
    return !!this.greet && (!this.greet.respId || !id || id === this.greet.respId);
  }
  /** A second greeting: stopped before it is heard, never shown or written down. `clear`: its audio is all that plays. */
  private drop(itemId: string, clear: boolean, why = "second greeting stopped (the greeting is said once per call)") {
    if (this.dropped.has(itemId)) return;
    this.dropped.add(itemId);
    this.saying.delete(itemId);
    this.line("tool", why);
    this.send({ type: "response.cancel" });
    if (clear) this.send({ type: "output_audio_buffer.clear" });
    this.set({ speaking: "" });
  }
  /** The greeting has played: what the microphone heard under it dropped, normal turn-taking back. */
  private greeted() {
    if (!this.greet || this.greet.done) return;
    this.greet.done = true;
    if (this.listen) return;
    this.send({ type: "input_audio_buffer.clear" });
    this.setTurns(this.turnDetection);
  }

  /** One response that says exactly this line, no tools: the words listen mode uses. `oob`: with no conversation in front. */
  private speak(line: string, instructions = sayExactly(line), oob = false) {
    const q: Speak = { instructions, ...(line ? { line } : {}), ...(oob ? { oob } : {}) };
    if (this.responding) return void (this.queuedSpeak = q);
    this.say(q);
  }
  private say(q: Speak) {
    // an acknowledgement sees none of his words (call_3457e739 answered them: "That's a great observation…").
    const oob = q.oob ? { conversation: "none", input: [] } : {};
    this.fixedNext = q.line ? words(q.line).length : undefined;
    this.send({ type: "response.create", response: { instructions: q.instructions, tool_choice: "none", ...oob } });
    this.responding = true;
  }

  private setTurns(td: Record<string, unknown> | null) {
    this.send({ type: "session.update", session: { type: "realtime", audio: { input: { turn_detection: td } } } });
  }

  /** listen mode on. No automatic replies from here (this engine answers each turn), a longer pause per turn. */
  private startListening(): boolean {
    if (this.listen) return true;
    this.listen = { since: this.clock.now(), held: [], warned: false, pre: new Set(this.pendingItems), acks: 0 };
    this.quietWarnAt = undefined;
    this.setTurns(LISTEN_TURN);
    this.line("tool", "listen mode on");
    this.set({ listening: true });
    return true;
  }

  /** One of his turns in listen mode: "done" sends it all, "bye" sends it all then hangs up, "expand" is answered, else held. */
  private heard(text: string) {
    const l = this.listen!;
    if (!text) return;
    const line = this.v.lines.length - 1;
    const done = text.match(LISTEN_DONE) ?? text.match(LISTEN_BYE);
    if (done) {
      // The words before "done" are feedback too; a full stop before it stays with them.
      const rest = text.slice(0, (done.index ?? 0) + (/^[.!?]/.test(done[0]) ? 1 : 0)).trim();
      if (rest) l.held.push({ text: rest, line });
      return void this.finishListening(LISTEN_BYE.test(text) && !LISTEN_DONE.test(text));
    }
    if (LISTEN_EXPAND.test(text)) {
      return this.speak(
        "",
        `You are in listen mode on a call: ${ownerName()} is giving feedback, and everything he says is held and sent to the desk in one message when he says done. He just asked you to say more: do what he asked in two or three short sentences (read back his points so far if he asked for that, from his own words since he said he wanted to give feedback), then say "Keep going, or say done when finished." Send nothing to the desk, and do not read out anything from the desk.`,
      );
    }
    l.held.push({ text, line });
    // an acknowledgement only after a real pause (tick), and at most one per LISTEN_ACK_GAP_MS; else silence.
    const now = this.clock.now();
    if (l.lastAck === undefined || now - l.lastAck >= LISTEN_ACK_GAP_MS) l.ackDue = now + LISTEN_ACK_WAIT_MS;
  }

  /** "done": listen mode off, his words to the desk as one message, the reply confirmed in one line when it comes. */
  private async finishListening(bye = false) {
    const l = this.listen;
    if (!l) return;
    this.listen = undefined;
    this.lastActivity = this.clock.now();
    this.set({ listening: false });
    this.setTurns(this.turnDetection);
    if (!l.held.length) {
      this.line("tool", "listen mode off (nothing held)");
      if (bye) return this.byeNow();
      return this.speak(LISTEN_EMPTY_LINE);
    }
    // No system note before this line: on call_ed357715 one made the voice ad-lib ("Noted, thanks for sharing…") instead of
    // saying it. That nobody relays any of it again is in the session's instructions and the listen tool's output.
    if (bye) this.byeNow(`${LISTEN_SEND_LINE.replace(" now.", ",")} and goodbye.`);
    else this.speak(LISTEN_SEND_LINE);
    const askId = await (this.sending = this.sendFeedback(l.held));
    this.sending = undefined;
    if (!askId) {
      if (!bye) this.nudge("The desk did not take his feedback. Tell him in one sentence; his words are in the call transcript in Chat.");
      return;
    }
    if (!bye) this.follow(askId, "his feedback", true);
    this.flush();
  }

  /** His held words to the desk, once. Their lines are tagged with the message id so the transcript does not carry them again. */
  private async sendFeedback(held: { text: string; line: number }[]): Promise<string | undefined> {
    const id = this.v.callId;
    if (!id) return undefined;
    const words = held.map((h) => h.text).join("\n");
    this.wordsFrom = this.v.lines.length;
    try {
      const r = await this.api.ask(id, `${ownerName()}'s feedback from this call, all of it in one message: file it once.`, true, words, "feedback");
      const at = new Set(held.map((h) => h.line));
      this.set({ lines: this.v.lines.map((x, i) => (at.has(i) ? { ...x, feedback: r.askId } : x)) });
      this.line("tool", `feedback sent to the desk as one message (${r.askId}): ${held.length} part${held.length === 1 ? "" : "s"}`);
      return r.askId;
    } catch (e) {
      this.line("tool", `feedback not delivered: ${(e as Error).message}`);
      return undefined;
    }
  }

  /** He said bye in listen mode: one goodbye line, then the line closes (as). */
  private byeNow(line = `Bye, ${ownerName()}.`) {
    this.line("tool", "hang up (he said bye in listen mode)");
    this.byeAt = this.clock.now();
    this.nudges = [];
    this.speak(line);
  }

  /** the owner said he is done. The goodbye said in this turn plays out, then the line closes (tick); none said: one now. */
  private byeRequested(c: { call_id: string; arguments: string }, spoke: boolean) {
    let said = "";
    try {
      said = String((JSON.parse(c.arguments || "{}") as { said?: string }).said ?? "").trim();
    } catch {
      /* no words */
    }
    this.line("tool", `hang up${said ? ` (he said: ${said})` : ""}`);
    this.byeAt = this.clock.now();
    this.quietWarnAt = undefined;
    this.nudges = [];
    if (!spoke) {
      this.send({ type: "conversation.item.create", item: { type: "function_call_output", call_id: c.call_id, output: JSON.stringify({ status: "hanging up", note: "Say one short goodbye now, nothing else." }) } });
      this.send({ type: "response.create", response: { tool_choice: "none" } });
      this.responding = true;
    }
  }

  /**
   * Watch one question to the desk. Nothing is said while it works. Its reply is said at once, at his next
   * pause (a question back to him after its answer; a failure in a few words).
   */
  private follow(askId: string, req: string, feedback = false) {
    this.asks.add(askId);
    this.set({ deskWaiting: this.asks.size });
    const short = req.length > 60 ? `${req.slice(0, 57)}…` : req;
    let toldChat = false;
    // One check at a time, and the answer is taken once: a slow check (the desk view can take seconds) used to overlap the
    // next ones, and each read the answer out again (call_283d1c45: one answer, three times).
    let busy = false;
    let done = false;
    const t = this.clock.every(async () => {
      if (done) return;
      if (this.v.phase !== "live") return this.unfollow(askId, t);
      if (busy) return;
      busy = true;
      const s = await this.api.askState(this.v.callId!, askId).catch(() => undefined);
      busy = false;
      if (!s || done) return;
      if (s.state === "answered" || s.state === "failed") {
        done = true;
        this.unfollow(askId, t);
        if (this.v.phase !== "live") return;
        if (s.state === "answered") {
          this.line("tool", `desk answered (${askId}): ${s.answer ?? ""}`);
          if (feedback) this.nudge(`The desk filed his feedback and replied:\n${s.answer ?? ""}\nTell him in ONE short sentence what was filed, beginning "Filed:", in the desk's words. Nothing else; do not read the feedback back.`, undefined, "none");
          else if (needsHisAnswer(s.answer ?? "")) this.nudge(deskQuestionNote(short, s.answer ?? ""));
          else this.nudge(deskReplyNote(short, s.answer ?? ""));
        } else this.nudge(`The desk did not get "${short}" (${s.answer ?? "error"}). Tell him in a few words ('The desk missed that. Type it in Chat?').`);
        return;
      }
      if (s.waitedMs >= ASK_GIVE_UP_MS) return this.unfollow(askId, t);
      // Listen mode: no spoken progress (it would break his flow); the answer itself waits in the queue until "done".
      // His feedback being filed: no progress chatter either (call_ed357715: four "still processing"), only "Filed:".
      if (this.listen) return;
      if (feedback) {
        if (!toldChat && s.waitedMs >= s.spokenWaitMs) {
          toldChat = true;
          this.nudge("The desk is still filing his feedback. Tell him in one sentence that what it filed will be in Chat.", undefined, "none");
        }
      }
      // no spoken progress on his questions either (call_3a2e181c: five "still in progress" in a minute).
    }, ASK_POLL_MS);
    this.timers.push(t);
  }
  private unfollow(askId: string, t: ReturnType<typeof setInterval>) {
    this.clock.stop(t);
    this.asks.delete(askId);
    this.set({ deskWaiting: this.asks.size });
  }

  /**
   * the call on ElevenLabs Agents. The agent speaks the greeting itself (first message) and calls the console's
   * tools as client tools; captions and the transcript come from its messages. The quiet hang-up is the agent's own;
   * the 20-minute limit, the console's beat (month cap, switch off) and Hang up stay this engine's.
   */
  /** a page on his screen through the page's hands; the answer is what the voice says. */
  private async openOnScreen(p: { page: string; id?: string; name?: string }): Promise<string> {
    if (!this.hands?.open) return "not shown: this page cannot move his screen";
    try {
      return await this.hands.open(p);
    } catch (e) {
      return `not shown (${(e as Error).message.slice(0, 80)})`;
    }
  }

  private async startEleven(s: StartAnswer): Promise<void> {
    // the ElevenLabs client opens its own microphone: ours only proved the permission.
    for (const t of this.mic?.getTracks() ?? []) t.stop();
    this.mic = undefined;
    callAudioSession(true);
    const id = s.call.id;
    const { startEleven, ELEVEN_ASK_WAIT_MS } = await import("./elevenSession");
    const said = () => this.v.lines.slice(this.wordsFrom).filter((l) => l.who === "owner").map((l) => l.text).join(" ");
    const walk = async (name: string, args: Record<string, unknown>) => {
      if (!this.api.tool) return "This page cannot walk the inbox.";
      const r = (await this.api.tool(id, name, args)) as { place?: string; id?: string; title?: string; objective?: string; link?: { label: string; url: string }; press?: { id: string; kind: string; button: string; words?: string; milestoneId?: string }; file?: { id: string; name: string; words: string } };
      if (r?.id && !name.endsWith("_objective") && name !== "file_objective_words") {
        this.set({ onCard: { id: r.id, place: r.place ?? "", ...(r.title ? { title: r.title } : {}), ...(r.link ? { link: r.link } : {}) } });
        try {
          (this.focus?.show ?? this.hands?.show)?.(r.id);
        } catch {
          /* the page is gone */
        }
      }
      // the objective the voice reads opens on his screen (never on a section's call: he stays on its cards)
      if (r?.id && r.objective && name.endsWith("_objective") && !this.focus) await this.openOnScreen({ page: "objective", id: r.id, ...(r.title ? { name: r.title } : {}) });
      if (r?.press) {
        const press = this.focus?.press ?? this.hands?.press;
        const done = press ? await press(r.press).catch((e) => `not pressed: ${(e as Error).message}`) : "not pressed: this page cannot press it";
        this.line("tool", `pressed ${r.press.button} on ${r.place ?? "the card"}: ${done}`);
        return JSON.stringify({ ...r, result: done, note: pressNote(done) });
      }
      if (r?.file) {
        const done = this.hands?.file ? await this.hands.file(r.file).catch((e) => `not filed: ${(e as Error).message}`) : "not filed: this page cannot file it";
        this.line("tool", `filed his words on ${r.place ?? "the objective"}: ${done}`);
        return JSON.stringify({ ...r, result: done });
      }
      this.line("tool", `${name.replace("_", " ")}${r?.place ? `: ${r.place}` : ""}`);
      return JSON.stringify(r ?? {});
    };
    const tools: Record<string, (a: Record<string, unknown>) => Promise<string>> = {
      quick_status: async () => {
        this.line("tool", "quick status");
        return (await this.api.status(id)).text;
      },
      ask_the_desk: async (a) => {
        const req = String(a.request ?? "").trim();
        const words = said();
        this.wordsFrom = this.v.lines.length;
        const r = await this.api.ask(id, req, !!a.confirmed, words);
        this.line("tool", `asked the desk (${r.askId}): ${req}`);
        this.set({ deskWaiting: this.v.deskWaiting + 1 });
        const t0 = this.clock.now();
        try {
          // the agent holds its turn on this answer; past the wait the answer still lands in Chat.
          while (this.clock.now() - t0 < ELEVEN_ASK_WAIT_MS && this.el) {
            await this.pause(ASK_POLL_MS);
            const st = await this.api.askState(id, r.askId).catch(() => undefined);
            if (st?.state === "answered" && st.answer) return `The desk answered: ${st.answer}`;
            if (st?.state === "failed") return `The desk did not take it (${st.answer ?? "no reason"}). Tell him in one line.`;
          }
          return "The desk is still working on it. Tell him its answer will be in Chat on the Team desk.";
        } finally {
          this.set({ deskWaiting: Math.max(0, this.v.deskWaiting - 1) });
        }
      },
      relay_to_desk: async (a) => {
        if (!this.api.relay) return "This line cannot pass words to a desk.";
        try {
          const r = await this.api.relay(id, a);
          this.line("tool", `passed his words to the ${r.desk === "social" ? "social" : "Team"} desk`);
          return r.result ?? "Passed on.";
        } catch (e) {
          return `Not passed (${(e as Error).message.slice(0, 120)}). Tell him in one line that it did not go through, and that the whole call still lands in his Team desk chat when it ends. Never promise to pass it later yourself.`;
        }
      },
      // the onboarding helper writes the new team's first objective (its call's relay, desk "objective").
      write_objective: async (a) => {
        if (!this.api.relay) return "This line cannot write it. Tell them in one line that the chat on their Home can add it.";
        const objective = String(a.objective ?? "").trim();
        try {
          const r = await this.api.relay(id, { desk: "objective", objective: objective.slice(0, 300), note: String(a.key_result ?? "").trim(), words: String(a.words ?? "").trim() || objective });
          this.line("tool", `wrote the objective: ${objective}`);
          return r.result ?? "Written.";
        } catch (e) {
          return `Not written (${(e as Error).message.slice(0, 120)}). Tell them in one line that it did not go through and that the chat on their Home can add it. Never say it is written.`;
        }
      },
      // the onboarding helper walks their own Bitwarden by invite (its call's relay, desk "bitwarden"); never a password or a code.
      bitwarden_step: async (a) => {
        if (!this.api.relay) return "This line cannot read their Bitwarden steps. Tell them the Connect your socials page has them.";
        const action = a.action === "start" ? "start" : "check";
        try {
          const r = await this.api.relay(id, { desk: "bitwarden", action, ...(action === "start" ? { email: String(a.email ?? "").trim(), server: a.server === "eu" ? "eu" : "com" } : {}) });
          this.line("tool", action === "start" ? "started their Bitwarden helper" : `Bitwarden: ${String(r.state ?? "checked")}`);
          return r.result ?? "No answer. Tell them the Connect your socials page has the steps.";
        } catch (e) {
          return `Not done (${(e as Error).message.slice(0, 120)}). Tell them in one line, and that the Connect your socials page has the same steps. Never say a step is done.`;
        }
      },
      ...Object.fromEntries(
        LOOKUP_TOOLS.map((n) => [
          n,
          async (a: Record<string, unknown>) => {
            if (!this.api.lookup) return "This line cannot look that up. Tell him you have no source for it on this call.";
            try {
              const r = await this.api.lookup(id, n, a);
              this.line("tool", `looked up ${n.replace(/_/g, " ")}`);
              return r.result ?? "No answer from the source. Tell him you have no source for it.";
            } catch (e) {
              return `The lookup failed (${(e as Error).message.slice(0, 120)}). Tell him in one line you could not read it now; never guess a number.`;
            }
          },
        ]),
      ),
      // another partner onto this same call: the console loads its package into the call's context; his
      // screen names who is on the line now. No hang-up, no second call.
      switch_to: (this.switchTool = async (a: Record<string, unknown>) => {
        if (!this.api.lookup) return "This line cannot switch. Stay as you are and tell him in one line.";
        // only his own words switch who he talks to (call_d3408c26): a topic, the talk moving on or his mood never do
        if (!heAskedToSwitch(this.v.lines)) {
          this.line("tool", "kept the line: he did not ask to switch");
          return NOT_ASKED;
        }
        try {
          this.switchedAt = this.clock.now();
          const r = await this.api.lookup(id, "switch_to", a);
          const x = JSON.parse(r.result ?? "{}") as { name?: string; person?: string; face?: string; result?: string };
          if (x.name) {
            this.set({ speaker: x.name, speakerPerson: x.person, speakerFace: x.face });
            this.line("tool", `switched to ${x.person ? `${x.person}, ` : ""}the ${x.name}`);
          }
          if (x.name) this.onDesk = /\bdesk\b|^(?:back|home)$/i.test(String(a.to ?? "").trim());
          return x.result ?? "Not switched. Tell him in one line.";
        } catch (e) {
          return `Not switched (${(e as Error).message.slice(0, 120)}). Stay as you are and tell him in one line.`;
        }
      }),
      // a change to his objectives, checked and read back first, written only on his yes (the console runs the writer)
      ...Object.fromEntries(
        CHANGE_TOOLS.map((n) => [
          n,
          async (a: Record<string, unknown>) => {
            if (!this.api.lookup) return "This line cannot change his objectives. Tell him in one line.";
            try {
              // his own words on this call ride along, so a key result he worded across several turns still counts as his
              const heard = this.v.lines.filter((l) => l.who === "owner").map((l) => l.text).join(" ").slice(-6000);
              const r = await this.api.lookup(id, n, n === "propose_objective_change" ? { ...a, heard } : a);
              this.line("tool", n === "confirm_objective_change" ? `changed his objectives: ${(r.result ?? "").slice(0, 80)}` : `checked a change to his objectives`);
              return r.result ?? "No answer. Tell him it is not written.";
            } catch (e) {
              return `Not done (${(e as Error).message.slice(0, 120)}). Tell him in one line that it is not written; never say it is.`;
            }
          },
        ]),
      ),
      // his screen by voice (a page, an objective by number, a card by number or code)
      show_on_screen: async (a) => {
        const page = String(a.page ?? "").trim().toLowerCase();
        const pick = { ...(a.number !== undefined && a.number !== null && a.number !== "" ? { number: a.number } : {}), ...(typeof a.code === "string" && a.code.trim() ? { code: a.code.trim() } : {}) };
        if (page === "card" || (page !== "objective" && "code" in pick)) return walk("read_card", pick);
        if (page === "objective") return "number" in pick ? walk("read_objective", pick) : walk("read_objective", {});
        const done = await this.openOnScreen({ page });
        this.line("tool", `showed ${page} on his screen`);
        return done;
      },
      listen_for_feedback: async () => "Listen mode is not on this line yet: let him talk without interrupting, say only a short Mm-hm in pauses, and when he says done pass all his words to the desk in one ask_the_desk.",
      ...Object.fromEntries([...CONSOLE_TOOLS].map((n) => [n, (a: Record<string, unknown>) => walk(n, a)])),
    };
    // a tool working holds the check-in; its answer is the agent's to say, even after a check-in
    const counted = Object.fromEntries(Object.entries(tools).map(([k, fn]) => [k, async (a: Record<string, unknown>) => {
      this.elTools++;
      try {
        return await fn(a);
      } finally {
        this.elTools--;
        this.allowEleven();
        this.lastActivity = this.clock.now();
      }
    }])) as typeof tools;
    this.el = await startEleven({
      signedUrl: s.signedUrl!,
      instructions: s.instructions,
      ...(s.voiceId ? { voiceId: s.voiceId } : {}),
      greeting: this.greeting,
      tools: counted,
      onLive: () => {
        this.startedAt = this.lastActivity = this.clock.now();
        this.set({ phase: "live" });
        this.timers.push(this.clock.every(() => this.elevenTick(), 1000));
        this.timers.push(this.clock.every(() => this.hearTick(), SPEECH_SAMPLE_MS));
        this.timers.push(this.clock.every(() => void this.beat(), BEAT_MS));
      },
      onLine: (who, text) => {
        // a second check-in (or anything) the agent starts in a silence it already checked in on: kept silent, off the screen
        if (who === "voice" && this.repeatInSilence()) return void this.hushEleven();
        // a tool the voice wrote as words instead of calling it (his call_e3dcf74d): run it now, tell the voice
        if (who === "voice") {
          const spoken = spokenToolCalls(text, [...Object.keys(counted), "end_call"]);
          if (spoken.length) {
            text = withoutToolMarkup(text);
            void this.runSpoken(spoken, counted);
          }
          if (!text) return;
        }
        this.lastActivity = this.clock.now();
        if (who === "owner") {
          this.lastOwnerAt = this.lastActivity;
          this.checkedIn = false; // his voice starts a new silence
          this.unhushEleven();
          this.followLang(text);
        }
        if (who === "voice" && this.v.speaker && !this.onDesk && BACK_TO_DESK.test(text)) this.backSaidAt = this.lastActivity;
        this.line(who, text);
        this.set(who === "owner" ? { hearing: "" } : { speaking: "" });
      },
      onMode: (speaking) => {
        if (speaking && this.repeatInSilence()) this.hushEleven();
        if (!speaking && this.elevenSpeaking) {
          this.elHeard = true;
          this.elQuietAt = this.lastActivity = this.clock.now();
          this.unhushEleven();
        }
        this.elevenSpeaking = speaking;
        // a muted repeat shows nothing either: no "speaking" mark on his screen
        this.set({ speaking: speaking && !this.elHush ? "…" : "" });
      },
      onEnded: (reason) => {
        if (this.v.phase !== "live" && this.v.phase !== "connecting") return;
        // the agent's own 20-minute cap closes the line as the agent: that is the limit, never his bye
        const atCap = reason === "bye" && !!this.limits && this.clock.now() - this.startedAt >= (this.limits.callMaxMin * 60 - 60) * 1000;
        if (atCap && this.talking() && this.away === undefined) return void this.rollover();
        void this.hangup(atCap ? "call_limit" : reason);
      },
      onError: (message) => this.set({ warn: message.slice(0, 200) }),
      onMic: (stream) => this.watchMic(stream),
      onVad: (score) => {
        if (score >= SPEECH_VAD) this.heardAt = this.clock.now();
      },
    });
    this.lock = (await this.media.wakeLock?.().catch(() => undefined)) ?? undefined;
    this.unsession = this.media.session?.({ hangup: () => void this.hangup("hangup"), toggleMute: () => this.setMuted(!this.v.muted) }) ?? undefined;
  }

  /** his microphone's level now, 0..1, as the line hears it (the call screen's meter reads it many times a second). */
  readLevel(): number {
    if (this.v.phase !== "live" || this.v.muted) return 0;
    // the microphone's own loudness (the voice note's meter), else the line's volume (a small linear number)
    const own = this.micLevel?.read() ?? 0;
    if (own > 0) return own;
    const raw = this.el?.level?.() ?? 0;
    return Math.max(0, Math.min(1, Math.sqrt(Math.max(0, raw)) * 1.6));
  }

  /** the ElevenLabs line's clock: elapsed time and the 20-minute limit (the agent ends a quiet call itself). */
  /** the voice said it went back to the desk and never called switch_to: the page switches, so his screen follows. */
  private backDue() {
    if (!this.backSaidAt || this.clock.now() - this.backSaidAt < BACK_SWITCH_WAIT_MS) return;
    const said = this.backSaidAt;
    this.backSaidAt = 0;
    if (this.switchedAt >= said - 1_500 || !this.v.speaker || !this.switchTool) return;
    // "Say the word ... or I'll hand you back to the desk" is an offer, not his ask (call_d3408c26): the line stays
    if (!heAskedToSwitch(this.v.lines)) return void this.el?.context(`You spoke of handing him back to the desk, but he never asked for it: you are still the ${this.v.speaker}, and the line stays with you. ${NOT_ASKED}`);
    void this.switchTool({ to: "desk" }).then((r) => this.el?.context(`You said you handed him back to the desk without calling switch_to; the page did it for you. ${r}`));
  }

  private elevenTick() {
    if (this.v.phase !== "live" || !this.limits) return;
    const elapsedS = Math.floor((this.clock.now() - this.startedAt) / 1000);
    this.set({ elapsedS });
    if (elapsedS >= this.limits.callMaxMin * 60 - ROLLOVER_EARLY_S && this.talking()) return void this.rollover();
    if (elapsedS >= this.limits.callMaxMin * 60) return void this.hangup("call_limit");
    if (!this.talking()) this.timeLeftDue(elapsedS);
    this.backDue();
    // said by the agent as soon as it is not talking and he has not just spoken
    if (this.timeLine && !this.elevenSpeaking && this.clock.now() - Math.max(this.lastOwnerAt, this.heardAt) >= HOLD_AFTER_HIM_MS && this.el?.say) {
      const l = this.timeLine;
      this.timeLine = undefined;
      this.allowEleven();
      this.el.say(clockNote(l));
    }
    const now = this.clock.now();
    // what the page asked for is said: the next thing the agent starts on its own is its own again
    if (this.elAllow && !this.elevenSpeaking && this.elQuietAt > 0 && now - this.elQuietAt >= EL_ALLOW_AFTER_MS) this.elAllow = false;
    // he has gone quiet: the voice checks in once, then waits until he speaks
    const checkInMs = (this.limits.checkInS ?? 0) * 1000;
    // his silence is measured on his microphone too: while he speaks (his words not in yet) it is not a silence
    // he spoke after the voice last finished: the reply is the voice's to give, so the check-in waits longer
    const owed = Math.max(this.heardAt, this.lastOwnerAt) > this.elQuietAt;
    if (checkInMs > 0 && this.elHeard && !this.checkedIn && !this.elevenSpeaking && !this.elTools && this.v.mic !== "lost" && this.el?.say && now - Math.max(this.lastActivity, this.heardAt) >= (owed ? Math.max(checkInMs, OWED_REPLY_MS) : checkInMs)) {
      this.checkedIn = true;
      this.allowEleven();
      const l = this.lang === "es" ? STILL_WITH_ME_LINE_ES : STILL_WITH_ME_LINE;
      this.el.say(`${CLOCK_MARK} He has gone quiet. Not from the caller: say exactly "${l}" and nothing else.`);
    }
  }

  /** ElevenLabs: his microphone carries his voice now (the agent quiet): his silence starts again from now. */
  private hearTick() {
    if (this.v.phase !== "live" || this.v.muted || this.elevenSpeaking) return;
    if (this.readLevel() >= SPEECH_LEVEL) this.heardAt = this.clock.now();
  }

  /** the call's language follows his word: asked for, or his first plain line in the other one; then it stays. */
  private followLang(text: string) {
    const first = !this.ownerSpoke;
    this.ownerSpoke = true;
    const asked = askedLang(text);
    const plain = lineLang(text);
    // two plain lines of his in a row in the other language: he speaks it now, so the check-in does too (call_f096e9a9)
    this.otherLines = plain && plain !== this.lang ? this.otherLines + 1 : plain ? 0 : this.otherLines;
    const want = asked ?? (first || this.otherLines >= 2 ? plain : undefined);
    if (!want || want === this.lang) return;
    this.otherLines = 0;
    this.lang = want;
    this.line("tool", `language: ${want === "en" ? "English" : "Spanish"} for the rest of the call`);
    this.el?.context(langNote(want));
  }

  /** ElevenLabs: the agent starts talking in a silence it already checked in on, unasked (its turn timeout woke it). */
  private repeatInSilence(): boolean {
    return !!this.el && this.checkedIn && !this.elAllow && !this.elTools;
  }

  /** ElevenLabs: the page asks the agent to speak now: what it says next is heard. */
  private allowEleven() {
    this.elAllow = true;
    this.elQuietAt = 0;
  }

  private hushEleven() {
    if (this.elHush) return;
    this.elHush = true;
    this.el?.volume?.(0);
  }

  private unhushEleven() {
    if (!this.elHush) return;
    this.elHush = false;
    this.el?.volume?.(1);
  }

  /** he spoke on this call within ROLLOVER_IF_SPOKE_MS: at the length cap the call goes on rather than ending. */
  private talking(): boolean {
    return this.lastOwnerAt > 0 && this.clock.now() - this.lastOwnerAt <= ROLLOVER_IF_SPOKE_MS;
  }

  private rolling = false;
  /** the length cap is near and he is still talking: end this call (its transcript posts) and go on as a new one at once. */
  private async rollover(): Promise<void> {
    if (this.rolling || !this.limits) return;
    this.rolling = true;
    const max = this.limits.callMaxMin;
    try {
      this.line("tool", `${max}-minute mark: the call goes on as a new call`);
      const last = resumeLines(this.v.lines);
      await this.hangup("call_limit");
      await this.start({ resumed: true, focused: !!this.focus, greeting: LIMIT_GREETING, resume: { reason: "limit", lines: last }, notice: `The call reached ${max} minutes at ${hhmm(this.clock.now())}, so it went on as a new call. Nothing was lost: the voice remembers the talk.` });
    } finally {
      this.rolling = false;
    }
  }

  /** once per call, the call's length limit comes near: the words go on screen and are queued to be said. */
  private timeLeftDue(elapsedS: number) {
    if (this.warned || !this.limits || elapsedS < this.limits.callWarnMin * 60) return;
    this.warned = true;
    const left = Math.max(1, this.limits.callMaxMin * 60 - elapsedS);
    this.timeLine = callLimitLine(left, this.lang);
    this.set({ warn: this.timeLine });
    this.line("tool", `time left: ${spanWords(left)}`);
  }

  private cleanupMedia() {
    for (const t of this.timers) this.clock.stop(t);
    this.timers = [];
    void this.el?.end();
    this.el = undefined;
    try {
      this.dc?.close();
    } catch {
      /* closed */
    }
    try {
      this.pc?.close();
    } catch {
      /* closed */
    }
    for (const t of this.mic?.getTracks() ?? []) t.stop();
    this.unwatchMic?.();
    this.unwatchMic = undefined;
    this.checkedIn = false;
    if (this.v.mic) this.set({ mic: undefined });
    void this.lock?.release().catch(() => undefined);
    callAudioSession(false);
    this.micLevel?.close();
    this.micLevel = undefined;
    this.unsession?.();
    this.pc = this.dc = this.mic = this.lock = this.unsession = undefined;
    this.responding = this.userSpeaking = this.playing = this.spoke = this.elevenSpeaking = this.elAllow = this.elHush = this.elHeard = false;
    this.elTools = this.elQuietAt = 0;
    this.quietWarnAt = this.byeAt = this.timeLine = undefined;
    this.lastOwnerAt = this.heardAt = 0;
    this.ownerSpoke = false;
    this.otherLines = this.backSaidAt = this.switchedAt = 0;
    this.onDesk = false;
    this.nudges = [];
    this.pendingCalls = [];
    this.asks.clear();
    this.wordsFrom = 0;
    this.listen = this.queuedSpeak = undefined;
    this.fixedNext = this.fixedNow = undefined;
    this.pendingItems.clear();
    this.greet = undefined;
    this.dropped.clear();
    this.saying.clear();
    if (this.v.listening) this.set({ listening: false });
  }

  /** Hang up (button, quiet timer, limit, console stop): close the line, then hand the transcript to the console. */
  /** a call this tab hung up whose hang-up never reached the console: ended now, so the next call is not refused. */
  private async endUnended(): Promise<void> {
    if (!this.api.endActive) return;
    for (const id of [...unended]) {
      await this.api.endActive(id).then(
        () => unended.delete(id),
        () => undefined,
      );
    }
  }

  /**
   * Tools the voice said as words instead of calling (his call_e3dcf74d): each runs now as if called, the voice is told what ran
   * and to call tools only through the tool interface (one leak in his call_e3dcf74d made every later tool a leak), and
   * a spoken end_call hangs up after the others ran.
   */
  private async runSpoken(spoken: { name: string; args: Record<string, string> }[], tools: Record<string, (a: Record<string, unknown>) => Promise<string>>): Promise<void> {
    const ran: string[] = [];
    for (const s of spoken) {
      if (s.name === "end_call" || !tools[s.name]) continue;
      this.line("tool", `${s.name.replace(/_/g, " ")} was said aloud, not called: run now`);
      ran.push(`${s.name}: ${await tools[s.name](s.args).catch((e) => `failed (${(e as Error).message.slice(0, 80)})`)}`);
    }
    this.el?.context(
      `Your last reply wrote ${spoken.map((s) => s.name).join(", ")} as words, and he heard them: that is not a call. ${ran.length ? `The page ran it for you now: ${ran.join(" | ").slice(0, 600)}. ` : ""}Call every tool only through the tool interface; never say a tool's name or write angle-bracket tags.`,
    );
    if (spoken.some((s) => s.name === "end_call")) setTimeout(() => void this.hangup("bye"), 4000);
  }

  async hangup(reason = "hangup"): Promise<void> {
    if (this.v.phase !== "live" && this.v.phase !== "connecting") return;
    const id = this.v.callId;
    // Hung up in listen mode (button, quiet, limit): what he said still reaches the desk, once.
    const held = this.listen?.held ?? [];
    this.listen = undefined;
    if (this.away !== undefined && AWAY_REASONS.has(reason)) this.droppedAway = { reason, at: this.clock.now(), since: this.away };
    this.set({ phase: "ending", endReason: reason, hearing: "", speaking: "" });
    this.cleanupMedia();
    await this.sending?.catch(() => undefined);
    if (held.length) await this.sendFeedback(held);
    // The last response.done may still be on its way to the meter: give it a moment.
    await new Promise((r) => setTimeout(r, 400));
    if (id) {
      const r = (await this.api.end(id, { reason, transcript: this.v.lines }).catch(() => (unended.add(id), undefined))) as { call?: CallInfo; monthUsd?: number } | undefined;
      if (r?.call) this.set({ costUsd: r.call.costUsd, monthUsd: r.monthUsd });
    }
    this.set({ phase: "ended", deskWaiting: 0 });
  }

  /**
   * the page went out of view (`visible` false: phone locked, app switched) or came back. Back: a line that dropped
   * meanwhile reconnects (within RECONNECT_WINDOW_MS), a live line gets its microphone back if it went mute, and the screen
   * says what happened.
   */
  async pageVisible(visible: boolean): Promise<void> {
    const now = this.clock.now();
    if (!visible) {
      if (this.away === undefined && (this.v.phase === "live" || this.v.phase === "connecting")) {
        this.away = now;
        this.line("tool", "phone locked or page hidden");
      }
      return;
    }
    const since = this.away;
    this.away = undefined;
    if (since === undefined && !this.droppedAway) return;
    // an ElevenLabs line holds its own microphone; it ends by itself when it drops (onEnded).
    if (this.el && this.v.phase === "live" && since !== undefined) {
      if (this.v.mic === "lost") await this.el.restartMic().catch(() => undefined);
      return void this.set({ notice: `The phone was locked for ${mmss(now - since)}. The call held; you are back on it.` });
    }
    if (this.v.phase === "live" && since !== undefined) {
      const st = this.pc?.connectionState;
      if (st === "failed" || st === "disconnected" || st === "closed" || this.dc?.readyState === "closed") {
        this.away = since; // the drop counts as while away
        await this.hangup("line_dropped");
        this.away = undefined;
      } else {
        await this.freshMic();
        // His silence while locked was not him: the quiet timers start again from now.
        this.lastActivity = now;
        this.quietWarnAt = undefined;
        if (this.listen) this.listen.since = now;
        this.line("tool", "page back in view");
        this.set({ notice: `The phone was locked for ${mmss(now - since)}. The call held; you are back on it.` });
        return;
      }
    }
    if (this.v.phase === "ending") await new Promise<void>((ok) => {
      const off = this.subscribe((v) => v.phase !== "ending" && (off(), ok()));
    });
    const d = this.droppedAway;
    if (!d || this.v.phase !== "ended") return;
    this.droppedAway = undefined;
    const what = `The phone locked at ${hhmm(d.since)} and the line dropped`;
    if (now - d.at > RECONNECT_WINDOW_MS) {
      this.set({ notice: `${what} at ${hhmm(d.at)}. That was a while ago, so it did not reconnect: press Call to talk again.` });
      return;
    }
    await this.start({ resumed: true, resume: { reason: "away", lines: resumeLines(this.v.lines) }, notice: `${what}. We lost you for ${lostFor(now - d.since)}. Reconnected at ${hhmm(now)}; the desk remembers the call.` });
  }

  /** The microphone went mute or ended under a live call (an iPhone while locked): take it again and send the new track. */
  private async freshMic() {
    const old = this.mic?.getAudioTracks()[0];
    if (!old || (old.readyState !== "ended" && !old.muted)) return;
    const mic = await this.media.microphone().catch(() => undefined);
    const t = mic?.getAudioTracks()[0];
    if (!mic || !t) return;
    t.enabled = !this.v.muted;
    const sender = this.pc?.getSenders?.().find((s) => s.track?.kind === "audio" || s.track === old);
    await sender?.replaceTrack(t).catch(() => undefined);
    old.stop();
    this.mic = mic;
    this.watchMic(mic);
  }

  /**
   * Watch the microphone's track: the phone stopping it (an iPhone with the screen off, a hidden page) shows on the call
   * bar at once and the voice says so; it coming back, or a new track, shows it on again. In view, the page takes it again.
   */
  private watchMic(stream: MediaStream) {
    const t = stream.getAudioTracks?.()[0];
    if (!t) return;
    this.micLevel?.close();
    this.micLevel = micMeter(stream);
    this.unwatchMic?.();
    const lost = () => this.micLost();
    const back = () => this.micBack();
    t.addEventListener?.("mute", lost);
    t.addEventListener?.("ended", lost);
    t.addEventListener?.("unmute", back);
    this.unwatchMic = () => {
      t.removeEventListener?.("mute", lost);
      t.removeEventListener?.("ended", lost);
      t.removeEventListener?.("unmute", back);
    };
    if (t.readyState === "ended" || t.muted) this.micLost();
    else this.micBack();
  }

  private micLost() {
    if (this.v.mic === "lost" || !busyPhase(this.v.phase) || this.v.phase === "ending") return;
    this.set({ mic: "lost" });
    if (this.v.phase !== "live") return;
    this.line("tool", "microphone stopped by the phone");
    this.checkedIn = true; // the voice says it now, not a second check later
    const lostLine = this.lang === "es" ? MIC_LOST_LINE_ES : MIC_LOST_LINE;
    // ElevenLabs: said at once where the line can (a marked note, never shown as his line), else on its next turn.
    this.allowEleven();
    if (this.el?.say) this.el.say(`${CLOCK_MARK} ${MIC_LOST_NOTE} Not from the caller: say exactly "${lostLine}" and nothing else.`);
    else if (this.el) this.el.context(`${MIC_LOST_NOTE} The next time you speak, say exactly "${lostLine}"`);
    else this.nudge(MIC_LOST_NOTE, sayExactly(lostLine), "none");
    // In view the page can take it again at once; hidden, it waits for the page to come back (pageVisible).
    if (this.away === undefined && !(typeof document !== "undefined" && document.hidden)) void (this.el ? this.el.restartMic() : this.freshMic()).catch(() => undefined);
  }

  private micBack() {
    const was = this.v.mic;
    if (was === "on") return;
    this.set({ mic: "on" });
    if (was === "lost" && this.v.phase === "live") {
      this.line("tool", "microphone back");
      this.el?.context(MIC_BACK_NOTE);
    }
  }

  /** forget a failed start's error (the call it collided with was hung up from this page). */
  clearError() {
    if (this.v.error && !busyPhase(this.v.phase)) this.set({ error: undefined });
  }

  /** The tab is closing: send the end with the transcript as a beacon (no await possible). */
  pageHide() {
    const id = this.v.callId;
    if (!id || (this.v.phase !== "live" && this.v.phase !== "connecting")) return;
    const held = this.listen?.held ?? [];
    if (held.length) void this.api.ask(id, `${ownerName()}'s feedback from this call, all of it in one message: file it once.`, true, held.map((h) => h.text).join("\n"), "feedback").catch(() => undefined);
    this.cleanupMedia();
    void this.api.end(id, { reason: "tab_closed", transcript: this.v.lines }, true);
    this.set({ phase: "ended", endReason: "tab_closed" });
  }
}

export { fetchVoiceApi } from "./callApi";

/**
 * Safari 17+ (iPhone): the page's audio session as a call ("play-and-record"), so the phone keeps the microphone and the
 * voice together the way a call app does, and back to "auto" when the call ends. Other browsers have no audioSession.
 */
/** an analyser on the call's microphone stream: its loudness, -60 dB (silence) to -12 dB (loud speech) as 0..1. */
export function micMeter(stream: MediaStream): { read(): number; close(): void } | undefined {
  try {
    const AC = typeof window === "undefined" ? undefined : ((window as any).AudioContext ?? (window as any).webkitAudioContext);
    if (!AC) return undefined;
    const ctx: AudioContext = new AC();
    if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
    const an = ctx.createAnalyser();
    an.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Uint8Array(an.fftSize);
    return {
      read: () => {
        if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
        an.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) sum += ((buf[i] - 128) / 128) ** 2;
        const rms = Math.sqrt(sum / buf.length);
        return rms <= 0 ? 0 : Math.max(0, Math.min(1, (20 * Math.log10(rms) + 60) / 48));
      },
      close: () => void ctx.close().catch(() => undefined),
    };
  } catch {
    return undefined;
  }
}

export function callAudioSession(on: boolean, nav: any = typeof navigator === "undefined" ? undefined : navigator): void {
  try {
    if (nav?.audioSession) nav.audioSession.type = on ? "play-and-record" : "auto";
  } catch {
    /* not settable here */
  }
}

/** The browser's microphone, peer connection and OpenAI's WebRTC call endpoint. */
export function browserMedia(audio: HTMLAudioElement): Media {
  return {
    microphone: () => {
      if (!navigator.mediaDevices?.getUserMedia) return Promise.reject(new Error("This browser does not let this page use the microphone (it needs https)."));
      return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    },
    peer: () => new RTCPeerConnection(),
    async exchange(sdp, clientSecret) {
      const r = await fetch(OPENAI_CALLS_URL, { method: "POST", body: sdp, headers: { authorization: `Bearer ${clientSecret}`, "content-type": "application/sdp" } });
      if (!r.ok) {
        const body = await r.text().catch(() => "");
        let why = body;
        try {
          const j = JSON.parse(body);
          why = [j?.error?.code, j?.error?.message].filter(Boolean).join(": ") || body;
        } catch {
          /* not JSON */
        }
        throw new Error(`OpenAI refused the call (${r.status}): ${why.slice(0, 240)}`);
      }
      return r.text();
    },
    play(stream) {
      audio.srcObject = stream;
      void audio.play().catch(() => undefined);
    },
    // taken again each time the page is back in view (the browser drops it on every lock).
    wakeLock: () => stickyWakeLock(),
    session: (h) => callMediaSession(h),
  };
}
