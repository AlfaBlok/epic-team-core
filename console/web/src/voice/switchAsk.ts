/**
 * Who he talks to on a call is his choice, never the voice's (his call call_d3408c26, 9 Dec: the desk voice
 * said "That's the house decision, so let me switch you to its manager" when he only asked about next destinations,
 * then the House manager offered "or I'll hand you back to the desk" and the page took the line back by itself;
 * "Why did the guy just pass me back to you? I didn't ask for it.").
 *
 *   his words ──▶ heAskedToSwitch ──yes──▶ switch_to runs (handoff, or back to the desk)
 *                       │
 *                       └──no──▶ NOT SWITCHED: stay, answer it yourself; ask him once if another manager would help
 *
 * A switch counts as asked only when his own latest line asks for it ("put me through to House", "back to the desk",
 * "pásame con el desk"), or he says yes to, or names the partner in, the voice's offer just before. A topic he
 * mentions, the talk moving on or his anger never switch.
 */

export type Turn = { who: "owner" | "voice" | "tool" | string; text: string };

const t = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** a verb that moves him to someone, said with "me": the target is whatever follows ("put me through to House"). */
const MOVE_ME = /\b(?:pass|put|patch|switch|transfer|connect|hand|take|get|send|move)\s+me\b|\blet me (?:talk|speak)\b|\b(?:can|could|may) i (?:talk|speak)\b|\bi(?:'d| would)? (?:like|want|wanna) to (?:talk|speak)\b|\bi want (?:to talk to |to speak (?:to|with) )?the\s+\w+\s+manager\b/;
/** a softer verb: it counts only with a partner word after it ("switch to the desk", "bring the house manager on"). */
const SOFT = /\b(?:switch|change|go|come|get|move|hand)(?: (?:us|it|him|over|back))* (?:back )?(?:to|over to)\b|\bbring (?:in|on|back)?\b|\b(?:talk|speak) (?:to|with)\b|\bback to\b|\bput (?:\w+ ){0,3}(?:on|back on|through)\b/;
/** who he may ask for: the desk, a manager, an objective, a partner on the line, or a name (a capital in the transcript). */
const PARTNER = /\b(?:desk|manager|objective|strategist|partner|whole picture|all (?:my )?objectives)\b/;
/** Spanish: "pásame con el desk", "ponme con el de la casa", "quiero hablar con", "vuelve al desk". */
const ES = /\b(?:pasar(?:me)? con|pasame|paseme|ponme con|cambiame|conectame|transfiereme|quiero hablar con|dejame hablar con|puedo hablar con|(?:vuelve|volver|regresa|regresar|de vuelta) al (?:team )?desk)\b/;
/** a question about what happened, never an ask: "Why did the guy just pass me back to you? I didn't ask for it." */
const PAST = /\b(?:why|did (?:you|he|she|they|the)|didn'?t|did not|never asked|por que)\b/;
/** a language, never a partner: "switch to English" changes the call's language (askedLang), not who speaks. */
const LANG = /\b(?:english|spanish|espanol|ingles|castellano|french|frances)\b/;
/** his short yes to an offer. */
const YES = /^\s*(?:yes|yeah|yep|yup|sure|ok(?:ay)?|please|do it|go ahead|go for it|si|vale|dale|claro|venga|por favor)\b/;
/** his no, or "keep it here": never a switch. */
const NO = /^\s*(?:no|nope|nah|not now|don'?t|stay|keep|quedate|mejor no)\b|\bstay with (?:you|me)\b|\bkeep it (?:with you|here)\b/;
/** the voice offered a switch in its line just before his. */
const OFFER = /\b(?:switch|pass|put|hand|bring|transfer|connect|take)\b[^.?!]*\b(?:manager|desk|on the line|back on|through|over)\b|\b(?:manager|desk)\b[^.?!]*\bback on\b|\b(?:pasarte|paso con|te paso|te pongo)\b/;

/** one line of his asks to change who he talks to (alone, without the voice's offer). */
export function asksForSwitch(line: string): boolean {
  const raw = line.trim();
  const s = t(raw);
  if (!s || NO.test(s) || PAST.test(s)) return false;
  if (ES.test(s)) return true;
  if (MOVE_ME.test(s)) {
    const after = s.slice(s.search(MOVE_ME));
    return !LANG.test(after) || PARTNER.test(after);
  }
  const m = SOFT.exec(s);
  if (!m) return false;
  const after = s.slice(m.index + m[0].length);
  const rawAfter = raw.slice(m.index + m[0].length);
  if (LANG.test(after) && !PARTNER.test(after)) return false;
  // "talk to Sam", "switch to House": a name the transcript wrote with a capital (never "I", never the line's first word)
  return PARTNER.test(after) || /^\s*(?:the\s+)?[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+/.test(rawAfter);
}

/** his yes (or the partner he names) right after the voice offered a switch, in one either-way question or not. */
function acceptsOffer(his: string, offer: string): boolean {
  const s = t(his);
  const o = t(offer);
  if (!OFFER.test(o) || NO.test(s)) return false;
  // "house manager back on, or do you want to stay with me?": a bare yes picks nothing, so it switches nothing
  const either = /\bor\b[^.?!]*\b(?:stay|keep|me|here)\b/.test(o);
  if (YES.test(s) && !either) return true;
  return PARTNER.test(s) || /\b(?:back on|put (?:him|her|them) (?:back )?on|switch me|pass me)\b/.test(s);
}

/**
 * did his own words ask for this switch? Reads his latest line (and the one before it when he spoke twice running:
 * the line splits a sentence), each with the voice's line just before it as the offer it may answer.
 */
export function heAskedToSwitch(turns: readonly Turn[]): boolean {
  const said = turns.filter((x) => x.who === "owner" || x.who === "voice");
  let seen = 0;
  for (let i = said.length - 1; i >= 0 && seen < 2; i--) {
    if (said[i].who !== "owner") {
      if (seen) break; // the voice spoke after his earlier line: only his latest turn counts
      continue;
    }
    seen++;
    if (asksForSwitch(said[i].text)) return true;
    const offer = said.slice(0, i).reverse().find((x) => x.who === "voice");
    if (offer && acceptsOffer(said[i].text, offer.text)) return true;
  }
  return false;
}

/** what the voice hears when it calls switch_to and he never asked (the page refuses the switch). */
export const NOT_ASKED =
  "NOT SWITCHED: he did not ask to change who he talks to. Stay as you are and answer him yourself on this topic. Never pass him on or take the line back because of the topic, the talk moving on or his mood: only his own words switch (\"put me through to House\", \"back to the desk\"). If another manager would help, ask him once in one short question, and switch only on his yes.";
