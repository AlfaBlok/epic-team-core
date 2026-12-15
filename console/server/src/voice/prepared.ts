import { ownerName } from "../identity.js";
import { levelName, type LevelCard } from "./levelCall.js";

/**
 * Every call he makes from his phone directory is prepared (the owner, 28 Nov: "it would be awesome if tomorrow
 * I could have these 16 calls ... when I'm talking to them, they already know their shit"). Like the social product's prepared topics
 * call, each call opens on its own one-line status and our proposal, made at the call's start from what the call
 * already reads (key results, where we are, the campaign onboarding, the spine), never a question back to him first.
 *
 *   board     ──▶ "N objectives, G green, the reddest are A and B. Our proposal: one by one, reddest first."
 *   objective ──▶ "G of T key results green, the first red is X, now v against t. Our proposal: <pitch | open work | his open question>."
 *   campaign  ──▶ "<its spine's Status>. Our proposal: <its spine's Next action>."
 */

/**
 * A prepared call says only who answers and asks what is on his mind; where we stand and our proposal are held back
 * until he asks or wants it to lead (his call_edd801b7, 29 Nov: "you're going too fast ... I'm calling you ... you're
 * jumping into a speech", which overtakes the 28 Nov status-first opening). An opening is `<greeting>${"HELD"}<held back>`:
 * voice.ts withGreeting says the first part and puts the second in the instructions beside it.
 */
export const HELD = " ||held|| ";
export const ON_YOUR_MIND = "What's on your mind?";
const flat = (s: string) => s.replace(/\s+/g, " ").trim();
/** words a voice can say: no links, codes, markdown or brackets; quotes made safe for the greeting's own quotes. */
export function sayable(s: string): string {
  return flat(
    s
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/https?:\/\/\S+/g, "")
      .replace(/\([^)]*\b(?:E\d+-[SA]\d+|EPIC-\d+|card|run_|call_|vn_|#\^?e-)[^)]*\)/gi, "")
      .replace(/\b(?:E\d+-[SA]\d+|EPIC-\d+|run_[0-9a-f-]+|call_[0-9a-f]+)\b/g, "")
      .replace(/[*_`#>]/g, "")
      .replace(/["“”]/g, "'"),
  )
    .replace(/\s+([,.;:?!])/g, "$1")
    .replace(/^[,.;:\s]+/, "")
    .trim();
}
/** cut at a word, never mid-word, and close the sentence (it is spoken). */
export function cut(s: string, max: number): string {
  const t = sayable(s).replace(/[.;:,\s]+$/, "");
  if (t.length <= max) return t;
  const head = t.slice(0, max);
  const sp = head.lastIndexOf(" ");
  return (sp > max * 0.5 ? head.slice(0, sp) : head).replace(/[.;:,\s]+$/, "");
}

const RED = ["red", "amber", "unknown", undefined];
/** the first key result that is not green, red first (his reddest one), with the number it is at. */
function reddest(c: LevelCard, idle = false): LevelCard["keyResults"][number] | undefined {
  for (const s of RED) {
    const k = c.keyResults.find((x) => (x.state ?? undefined) === s && x.state !== "green" && (!idle || !x.tickets?.length));
    if (k) return k;
  }
  return undefined;
}
const numberOf = (k: LevelCard["keyResults"][number]) =>
  k.value ? `, now ${cut(k.value, 40)}${k.target ? ` against ${cut(k.target, 40)}` : ""}` : ", no number yet";

/** the pitch's first line when the objective's campaign onboarding has one ready (docs/plans/campaign-onboarding). */
const pitchReady = (onboarding?: string) => !!onboarding && /^## The pitch\b/m.test(onboarding) && /^\s*1\.\s+\S/m.test(onboarding.split(/^## The pitch\b/m)[1] ?? "");
const briefOpen = (onboarding?: string) => /^- Still open[^:]*:\s*(.+)$/im.exec(onboarding ?? "")?.[1];

/** what we propose on one objective: the prepared pitch, else work on a red key result nothing moves, else his first open question. */
export function objectiveProposal(c: LevelCard, o: { onboarding?: string; open?: string[] } = {}): string {
  if (pitchReady(o.onboarding)) return "I walk you through the one-week plan we prepared, slide by slide, and you say yes, no or change";
  const idle = reddest(c, true);
  if (idle) return `we open work this week on '${cut(idle.label, 90)}', since nothing moves it yet`;
  const k = reddest(c);
  const q = o.open?.map((x) => cut(x, 140)).find((x) => x.length > 8);
  if (q) return `we settle one open question first: ${q.charAt(0).toLowerCase()}${q.slice(1).replace(/\?$/, "")}?`;
  const b = briefOpen(o.onboarding);
  if (b) return `we settle what is still open in the brief: ${cut(b, 120)}`;
  if (k) return `we agree this week's one step on '${cut(k.label, 90)}'`;
  return "we agree this week's one step to keep every key result green";
}

/** a spoken sentence's end: a question keeps its mark, anything else gets a full stop. */
const end = (s: string) => (/[?.!]$/.test(s) ? s : `${s}.`);

/** what this objective's manager has ready for him today: the research and the one-week pitch, when written. */
export function readyFor(onboarding?: string): "research and pitch" | "research" | "pitch" | undefined {
  const research = !!onboarding && /^## Research\b/m.test(onboarding) && /\S/.test((onboarding.split(/^## Research\b[^\n]*\n/m)[1] ?? "").split(/^## /m)[0] ?? "");
  const pitch = pitchReady(onboarding);
  return research && pitch ? "research and pitch" : research ? "research" : pitch ? "pitch" : undefined;
}
const READY_WORDS = { "research and pitch": "the research and the one-week pitch", research: "the research", pitch: "the one-week pitch" } as const;
const FIRST_WORDS = { "research and pitch": "the research", research: "the research", pitch: "the pitch" } as const;

/**
 * The big things this objective's manager leads him through today, in order, at most five (his call_d70ea6cf, 28 Nov
 * 16:34Z: "sigo siendo un poco yo que te oriento a ti ... hay como cinco grandes cosas que tienes que hablar conmigo y que me
 * lleves"; and "me deberías ofrecer tú ... 'Hoy tengo disponible el resultado del research'"): what is ready for him
 * first, then what waits on him in his inbox (asked and answered on the call), the red key results nothing moves, his
 * open questions, what is still open in the brief.
 */
export function managerAgenda(c: LevelCard, o: { onboarding?: string; open?: string[]; asks?: string[] } = {}): string[] {
  const out: string[] = [];
  const r = readyFor(o.onboarding);
  if (r === "research and pitch" || r === "research") out.push("The research, ready for him: who the rivals are, what they sell and what they charge, and where our gap is");
  if (r === "research and pitch" || r === "pitch") out.push("The one-week pitch, ready for him: walk it slide by slide, one sentence each, and get his yes, no or change");
  for (const a of (o.asks ?? []).slice(0, 2)) out.push(`Waiting on him in his inbox, to ask and settle on this call: ${cut(a, 200)}`);
  const idle = c.keyResults.filter((k) => k.state !== "green" && !k.tickets?.length).slice(0, 2);
  for (const k of idle) out.push(`The key result '${cut(k.label, 120)}'${k.value ? `, now ${cut(k.value, 40)}${k.target ? ` against ${cut(k.target, 40)}` : ""}` : ""}: nothing moves it yet; propose the step that would`);
  for (const q of (o.open ?? []).map((x) => cut(x, 160)).filter((x) => x.length > 8).slice(0, 2)) out.push(`An open question on it: ${q}`);
  const b = briefOpen(o.onboarding);
  if (b) out.push(`Still open in the brief: ${cut(b, 160)}`);
  if (out.length < 5) out.push("This week's one step that turns the next key result green");
  return [...new Set(out)].slice(0, 5);
}

/**
 * an objective manager's first words: who and whose manager (his call_f00697ec asked "¿quién eres tú?" twice), what is
 * ready for him today, and that it leads him through the big things, one at a time (his call_d70ea6cf, which replaces the
 * 14:09Z "what's new since we last spoke" opening of call_2332dcc1: the newest word wins).
 */
export function objectiveOpening(c: LevelCard, o: { onboarding?: string; open?: string[]; person?: string; asks?: string[] } = {}): string {
  const full = sayable(c.name.replace(/\s*\(with:.*$/, ""));
  const who = o.person ? `${sayable(o.person)} here, the manager of ${full}` : `the manager of ${full} here`;
  const r = readyFor(o.onboarding);
  const n = managerAgenda(c, o).length;
  const ready = r ? ` Ready for you today: ${READY_WORDS[r]}. Start there, or what's on your mind?` : ` ${ON_YOUR_MIND}`;
  return `Hi ${ownerName()}, ${who}.${ready}${HELD}In one line: ${cut(c.krs, 60)}. You lead him through ${n} big things, one at a time, starting with ${r ? FIRST_WORDS[r] : "the first"}.`;
}
/** the objective call's prepared rule: it leads through its agenda, and never re-asks what his answers settle. */
export const objectiveRule = (c: LevelCard, o: { onboarding?: string; open?: string[]; asks?: string[] } = {}) =>
  [
    `This call is prepared and you lead it once he has said what is on his mind (his words, 28 Nov: "hay como cinco grandes cosas que tienes que hablar conmigo y que me lleves"; 29 Nov: "I'm calling you ... you're jumping into a speech"). Your greeting said who you are and what is ready for him, and asked what is on his mind. Your agenda for this call, in this order:`,
    ...managerAgenda(c, o).map((a, i) => `${i + 1}. ${a}`),
    `Take one item at a time: in one or two sentences say where it stands and what is ready, give your view and one proposal with its reason (for the first one: ${end(objectiveProposal(c, o))}), and settle it with him: his decision is passed with relay_to_desk as he says it. Then say which item is next and go on. He never has to guess what you have or steer you. When he raises something else, follow him, then bring him back to the next item. Before the call ends, say in one line which items are settled and which are left.`,
    "A question waiting on him in his inbox is asked here like any item: read it in plain words with our recommendation, take his answer and pass it with relay_to_desk, naming the question.",
    "His recorded answers settle their points (his newest words in force, the brief, what earlier calls decided, all below): never ask any of them again; build on them and say which one you build on.",
  ].join("\n");

/** a campaign manager's first words: its spine's Status and Next action, else its objective's line. */
export function campaignOpening(title: string, state: string[], card?: LevelCard, o: { onboarding?: string; open?: string[] } = {}): string {
  const line = (k: string) => state.find((l) => l.startsWith(`${k}:`))?.slice(k.length + 1);
  const status = line("Status") ?? line("Result");
  const next = line("Next action");
  const stand = status ? cut(status, 170) : card ? cut(card.krs, 60) : "nothing written on its spine yet";
  const prop = next ? cut(next, 200) : card ? objectiveProposal(card, o) : "we agree this week's one step";
  return `Hi ${ownerName()}, the ${levelName(title)} here. ${ON_YOUR_MIND}${HELD}Where we stand: ${stand}. Our proposal: ${end(prop)}`;
}

/**
 * the objectives a call talks about (his vn_edf2a6fd of 15 Dec: "The phone is about the other guys ... You're
 * talking about the live objectives. It's not talking about itself"): the umbrella over his list (objective zero) is never
 * one of them, and when the file's live order now is known (pursuits.ts liveOrderNow) the cards follow it, so his newest
 * reorder opens the next call even before the scorecards' slower rebuild has caught up. A card the order no longer
 * holds (switched off or parked since) is left out; with no order read, the cards keep theirs.
 */
export function callCards<T extends { id: string; umbrella?: boolean }>(cards: T[], order?: string[]): T[] {
  const live = cards.filter((c) => !c.umbrella);
  if (!order?.length) return live;
  const at = new Map(order.map((id, i) => [id, i]));
  const held = live.filter((c) => at.has(c.id));
  return held.length ? held.sort((a, b) => at.get(a.id)! - at.get(b.id)!) : live;
}

/** the call's one rule on what it talks about: his live objectives from his number one, never itself. */
export const LIVE_OBJECTIVES_RULE = (top?: string) =>
  [
    `This call is about his live objectives, in his order${top ? `, and his number one right now is ${top}: when you lead, start there` : ""}. His order is his newest word: when he moved an objective up or down, the list below already shows it, so never open on an older order.`,
    "Never talk about yourself, this call, the desk or how his priorities are kept (a list of objectives that makes sense, an order, an objective zero) unless he asks about that himself: talk about the objectives, their key results and what moves them.",
  ].join("\n");

/** the board's first words (his Team desk manager, over every objective): his number one by name, then what is on his mind. */
export function boardOpening(cards: (Pick<LevelCard, "name" | "light"> & { umbrella?: boolean })[], role: string, person?: string): string {
  const who = person ? `${sayable(person)} here, your ${role}` : `your ${role} here`;
  // never objective zero (his step note of 15 Dec: "it normally starts with the objective zero thing, and I always struggle
  // to understand what is he really talking about"): the first words name his number one live objective, by full name.
  cards = cards.filter((c) => !c.umbrella);
  if (!cards.length) return `Hi ${ownerName()}, ${who}. ${ON_YOUR_MIND}${HELD}Our proposal: we go through his objectives in his order, top five first.`;
  const hi = `Hi ${ownerName()}, ${who}. Your number one right now is ${cut(cards[0]!.name, 60)}: start there, or what's on your mind?`;
  const green = cards.filter((c) => c.light === "green").length;
  // his order is his priority (call_f096e9a9: "we can have 15, so long as we know which are the top five"): the top five by
  // full name (several share a goal: "Get to MVP"), never a pick of the reddest across the whole list.
  const top = cards.slice(0, 5).map((c) => cut(c.name, 60));
  const red = cards.slice(0, 5).filter((c) => c.light === "red").map((c) => cut(c.name, 60));
  const list = top.length > 1 ? `${top.slice(0, -1).join(", ")} and ${top[top.length - 1]}` : top[0];
  const reds = red.length ? `; red among them: ${red.join(" and ")}` : "";
  return `${hi}${HELD}He has ${cards.length} live objectives, ${green} green. His top ${top.length}, in his order: ${list}${reds}. Our proposal: we start with his number one, ${top[0]}, agree its step for this week, then go down his order.`;
}

/** the rule every prepared call adds: lead, never re-ask what his recorded answers settle. */
export const PREPARED_RULE = [
  "This call is prepared: your greeting only said who you are and asked what is on his mind, because he called you and speaks first. Where we stand and our proposal are written beside your greeting: say them, in one or two sentences, only when he asks where we stand, asks you to lead or has nothing of his own; when he wants something else, follow him.",
  "His recorded answers settle their points (his newest words in force, the brief, what earlier calls decided, all below): never ask any of them again; build on them and say which one you build on.",
  "If the greeting was not said in his language, say it again in his language in one short sentence.",
].join("\n");
