import { ownerName } from "../identity.js";
import { MANAGER_MANNER } from "./levelCall.js";

/**
 * Switch on the same call (the owner, 27 Nov: "why is it that we need to really hand over? ... Can
 * you like load the strategy package into your context?"). A TEST on ElevenLabs showed one live call can: a client tool
 * returns that objective's package and the agent answers from it about a second later, same call, same line, nothing lost.
 *
 *   desk call ── "let's do Testers" ──▶ switch_to("Testers") ──▶ console: that objective's package (levelKnows)
 *        ▲                                       │                         │
 *        │                                       ▼                         ▼
 *        └──── switch_to("desk") ◀── "<objective> manager" on his screen ◀─ the agent speaks as its manager
 *
 * Which calls have it: the Team desk manager (/coach, Partner in his chat), the Team desk manager (/briefing) and the
 * strategy call. Its result goes into the call's context; the page puts the new name on the call screen.
 */

export const SWITCH_TOOL = {
  type: "function",
  name: "switch_to",
  description: `Bring another partner onto this same call: the manager of one of ${ownerName()}'s objectives (to: its whole name with its product, "Product: goal", as in his list, or its number in his order: several products share a goal like "Get to MVP"), or back to the desk (to: "desk"). Loads that partner's whole package (key results with today's numbers, plan, where we are, his newest words, what waits on him) into this call and puts its name on his screen. Say first, in one line, who you are switching to.`,
  parameters: {
    type: "object",
    properties: { to: { type: "string", description: 'The objective by its whole name with its product ("Voice: Get to MVP", never "Get to MVP" alone) or its number in his order, or "desk" to come back.' } },
    required: ["to"],
    additionalProperties: false,
  },
};

/**
 * the rule every call with switch_to adds to its instructions: switch only on his own words, what to say, how to come back.
 * Topic never switches (his call call_d3408c26, 9 Dec: "Why did the guy just pass me back to you? I didn't ask
 * for it."): the call page refuses a switch_to he did not ask for (web voice/switchAsk.ts).
 */
export function switchRule(home: string): string {
  return [
    `Switching partner on this call: you start as the ${home}. Only his own words switch who he talks to: switch when he asks for another manager or the desk ("put me through to House", "pass me to Sam", "back to the desk"), never because the talk turns to an objective, moves on, or he is upset. When the talk turns to one objective, stay and answer it yourself from what you hold; if its manager would truly help, ask him once in one short question ("Want me to put you through to its manager?") and switch only on his yes.`,
    `When he asks, say in one line "Switching to the <objective> manager: everything we said stays on this call", then call switch_to with that objective. From its answer on you ARE that manager: say its name if he asks who he is talking to, and answer from its package, never from memory. Name the objective by its whole name with its product, as in his list ("Voice: Get to MVP", never "Get to MVP" alone): several products have a goal of the same name.`,
    `The way back is his too: when he asks for the desk or the whole picture, call switch_to (to: "desk" brings back the ${home}). Never take the line back or pass him on by yourself, never offer it as a way out of a hard moment, and never say you are back at the desk, or speak as anyone else, without calling switch_to first. If switch_to answers NOT SWITCHED, you stay who you are. Never hang up to hand over, and never say another call will ring: the switch happens on this call.`,
  ].join("\n");
}

export type SwitchCard = { id: string; name: string };

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9: ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
/** an objective's name split in two: its product ("voice") and the words after it ("get to mvp"). */
const parts = (name: string) => {
  const f = fold(name.replace(/\s*\(with:.*$/, ""));
  const m = /^([^:]{1,30}):\s*(.*)$/.exec(f);
  return m ? { product: m[1].trim(), goal: m[2].replace(/:/g, " ").trim() } : { product: "", goal: f.replace(/:/g, " ").trim() };
};
const squash = (s: string) => s.replace(/[^a-z0-9]+/g, "");
const STOP = new Set(["the", "and", "objective", "manager", "get", "pass", "me", "to", "with", "for", "of", "one", "epic"]);

/**
 * the products `to` names, by its words ("voice", "epic team", "EpicTeam", "Voice:"): a product's name, spaces left out,
 * is one of its words or two or three of them run together.
 */
function productsNamed(products: string[], to: string): Set<string> {
  const w = fold(to).replace(/:/g, " ").split(" ").filter(Boolean);
  const runs = new Set<string>();
  for (let i = 0; i < w.length; i++) for (let n = 1; n <= 3 && i + n <= w.length; n++) runs.add(w.slice(i, i + n).join(""));
  return new Set(products.filter((p) => p && runs.has(squash(p))));
}

/**
 * which objective `to` names: its number in his order, its id, its whole name, else the words after its product, among
 * the objectives of the product `to` names when it names one (his call_f096e9a9: "Voice: Get to MVP" brought another product's
 * "Get to MVP" manager twice, because the product was dropped before matching). Words that fit objectives of more than
 * one product, with no product named ("Get to MVP" alone), match none: the voice asks which one.
 */
export function pickObjective<T extends SwitchCard>(cards: T[], to: string): T | undefined {
  const all = pickAll(cards, to);
  return all.length === 1 ? all[0] : undefined;
}

function stripProducts(words: string[], named: Set<string>): string[] {
  let w = words;
  for (const p of named) {
    const sp = squash(p);
    find: for (let i = 0; i < w.length; i++)
      for (let n = 1; n <= 3 && i + n <= w.length; n++)
        if (w.slice(i, i + n).join("") === sp) {
          w = [...w.slice(0, i), ...w.slice(i + n)];
          break find;
        }
  }
  return w;
}

/** every objective `to` could name, best first; one entry is a sure match, several mean ask which. */
export function pickAll<T extends SwitchCard>(cards: T[], to: string): T[] {
  const t = to.trim();
  if (!t) return [];
  const n = /^#?\s*(\d{1,2})$/.exec(t)?.[1];
  if (n) return cards[Number(n) - 1] ? [cards[Number(n) - 1]] : [];
  const byId = cards.find((c) => c.id === t);
  if (byId) return [byId];
  const want = fold(t);
  const whole = cards.filter((c) => squash(fold(c.name.replace(/\s*\(with:.*$/, ""))) === squash(want));
  if (whole.length === 1) return whole;
  const named = productsNamed([...new Set(cards.map((c) => parts(c.name).product))], t);
  const pool = named.size ? cards.filter((c) => named.has(parts(c.name).product)) : cards;
  // the words after the product: the first run of his words that spells a product he named is taken out
  const goal = stripProducts(want.replace(/:/g, " ").split(" ").filter(Boolean), named).join(" ");
  const g = squash(goal);
  if (!g) return named.size ? pool : [];
  const same = pool.filter((c) => squash(parts(c.name).goal) === g);
  if (same.length) return same;
  // "get to mvp clinic" holds "get to mvp" whole: the longest objective name inside his words wins
  const holds = pool.filter((c) => g.length > 3 && g.includes(squash(parts(c.name).goal)));
  if (holds.length) {
    const longest = Math.max(...holds.map((c) => squash(parts(c.name).goal).length));
    return holds.filter((c) => squash(parts(c.name).goal).length === longest);
  }
  // "launch" is inside "launch acme": every objective whose name holds his words (several: ask which)
  const inside = pool.filter((c) => squash(parts(c.name).goal).includes(g));
  if (inside.length) return inside;
  const words = new Set(goal.split(" ").filter((w) => w.length > 2 && !STOP.has(w)));
  let best: T[] = [];
  let score = 0;
  for (const c of pool) {
    const s = new Set(fold(c.name).replace(/:/g, " ").split(" ").filter((w) => words.has(w))).size;
    if (s > score) [best, score] = [[c], s];
    else if (s && s === score) best.push(c);
  }
  return best;
}

// "EpicDesk Clinic" is a product, never the desk: "desk" inside "EpicDesk" names the objective
export const isDesk = (to: string) =>
  /^(desk|back|team desk|the desk|home|all|everything)$/i.test(to.trim()) || (/\bdesk\b/i.test(to) && !/\bepic\s*desk\b/i.test(to));

/**
 * the switch_to answer: `{ name, result }`. `name` is who is on the line now (the page shows it); `result` goes into the
 * call's context. `objectiveName` names an objective's manager the same way as the web (whoAnswers.ts) and levelCall.ts.
 */
export async function switchAnswer(
  to: string,
  o: { home: string; cards: () => Promise<SwitchCard[]>; pack: (card: SwitchCard) => Promise<string>; deskPack?: () => Promise<string>; objectiveName: (name: string) => string },
): Promise<{ name: string; objective?: string; result: string }> {
  const want = String(to ?? "").trim();
  if (!want || isDesk(want)) {
    const back = o.deskPack ? await o.deskPack().catch(() => "") : "";
    return {
      name: o.home,
      result: [`SWITCHED: you are now the ${o.home}, over all of ${ownerName()}'s objectives, on this same call. Say in one line, in the call's language, who you are now (never that you are "back" unless you were on this call before); everything said on this call stays.`, back].filter(Boolean).join("\n\n"),
    };
  }
  const cards = await o.cards();
  const all = pickAll(cards, want);
  const card = all.length === 1 ? all[0] : undefined;
  if (!card) {
    if (all.length > 1)
      return { name: "", result: `NOT SWITCHED: "${want.slice(0, 80)}" fits ${all.length} objectives: ${all.map((c) => c.name).join("; ")}. Ask him which one, in one short question, naming each by its product, then call switch_to with the whole name (Product: goal).` };
    const list = cards.map((c, i) => `${i + 1}. ${c.name}`).join("; ");
    return { name: "", result: `NOT SWITCHED: no objective matches "${want.slice(0, 80)}". His objectives: ${list || "none could be read"}. Ask him which one, in one short question.` };
  }
  // a merged objective's name carries "(with: …)": his screen names the objective alone.
  const name = o.objectiveName(card.name.replace(/\s*\(with:.*$/, "").trim() || card.name);
  const pack = await o.pack(card).catch(() => "");
  return {
    name,
    objective: card.name,
    result: [
      `SWITCHED: you are now the ${name}, the manager of "${card.name}", on this same call. Speak as the ${name} from now on (say so in one line if you have not), and answer from this package only, exactly: never round or guess a number. switch_to "desk" brings back the ${o.home}, only when he asks for it: never hand him back or on by yourself, whatever the topic or his mood, and when he asks, always call switch_to, never say it in words alone (his screen shows only who switch_to put on the line). If "${card.name}" is not the objective he asked for, say so in one line and switch at once to the right one, by its whole name.`,
      MANAGER_MANNER,
      pack || "Its package could not be read right now: say so once, and offer to pass his question to the Team desk.",
    ].join("\n\n"),
  };
}
