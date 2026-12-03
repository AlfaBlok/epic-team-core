import fs from "node:fs";
import path from "node:path";

/**
 * The learner's fit check (the owner's note e-a731f3, 3 Dec 2026: "when I learn something, I need to perhaps
 * update the, the blueprint ... Is it consistent with the things that matter, you know, like the context, the blueprint,
 * the plan?"). Before a learning reaches his card, the learner reads it against three things and says which one line it
 * touches:
 *
 *   the learning ──▶ her objectives   (the clinic's own, from its set-up call: clinic.objectives)
 *                ──▶ her plan         (her instructions' "How you look after a patient" steps, read from the built prompt)
 *                ──▶ the Blueprint    (docs/blueprint/README.md: the hard truths and what every front desk does and never does)
 *        │
 *        ▼  one verdict on the card, with the line it touches
 *   fits          it agrees with a line, or touches none and contradicts none
 *   conflicts     it says the opposite of a line (a "never" it would make her do, or a goal it would stop)
 *   needs-update  it changes a line (another number, or "instead"): approve it and change that line too
 *
 * Plain code, no model: the same sentence always gets the same verdict, so it can be read and tested.
 */

export type FitSource = "objectives" | "plan" | "blueprint";
export interface FitLine {
  source: FitSource;
  /** where the line sits: "objective 1", "step 2", "hard truths", "every front desk". */
  where: string;
  text: string;
}
export interface Fit {
  verdict: "fits" | "conflicts" | "needs-update";
  /** the one line it touches; absent when it touches none. */
  line?: FitLine;
  /** the clause of that line it touches, quoted on the card. */
  clause?: string;
  /** the lines read, per source (the card says what was checked). */
  read: Record<FitSource, number>;
}

/** where the engine's Blueprint lives in the home checkout. */
export const BLUEPRINT_FILE = "docs/blueprint/README.md";
/** the Blueprint's sections the learner reads, as bullets. */
const BLUEPRINT_SECTIONS: { heading: RegExp; where: string }[] = [
  { heading: /^## Hard truths\s*$/, where: "hard truths" },
  { heading: /^### Every front desk, the same for every clinic\s*$/, where: "every front desk" },
];

/** the Blueprint's lines the learner reads: its hard truths and what every front desk does and never does. */
export function blueprintLines(text: string): FitLine[] {
  const out: FitLine[] = [];
  const lines = text.split("\n");
  for (const s of BLUEPRINT_SECTIONS) {
    const at = lines.findIndex((l) => s.heading.test(l));
    if (at < 0) continue;
    for (const l of lines.slice(at + 1)) {
      if (/^#{1,3} /.test(l)) break;
      if (l.startsWith("- ")) out.push({ source: "blueprint", where: s.where, text: l.slice(2).trim() });
    }
  }
  return out;
}

/** the Blueprint of a home checkout (the folder that holds docs/), [] when it cannot be read. */
export function readBlueprintLines(home: string | undefined): FitLine[] {
  if (!home) return [];
  try {
    return blueprintLines(fs.readFileSync(path.join(home, BLUEPRINT_FILE), "utf8"));
  } catch {
    return [];
  }
}

const PLAN_HEAD = /^# (How you look after a patient|Cómo atiendes a un paciente|Com atens un pacient)\s*$/;
/** her plan: the lines of her instructions' "How you look after a patient" section, read from the prompt she is built with. */
export function planLines(prompt: string): FitLine[] {
  const lines = prompt.split("\n");
  const at = lines.findIndex((l) => PLAN_HEAD.test(l));
  if (at < 0) return [];
  const out: FitLine[] = [];
  for (const l of lines.slice(at + 1)) {
    if (/^# /.test(l)) break;
    const t = l.trim();
    if (!t) continue;
    const n = /^(\d+)\.\s+(.*)$/.exec(t);
    out.push(n ? { source: "plan", where: `step ${n[1]}`, text: n[2] } : { source: "plan", where: "her rules for a patient", text: t });
  }
  return out;
}

/** her objectives: the clinic's own, in the owner's words. */
export function objectiveLines(objectives: { goal: string; measure?: string; target?: string }[] | undefined): FitLine[] {
  return (objectives ?? []).map((o, i) => ({ source: "objectives", where: `objective ${i + 1}`, text: `${o.goal}${o.measure ? `, measured by ${o.measure}` : ""}${o.target ? `, target ${o.target}` : ""}` }));
}

// ---------- reading two sentences against each other ----------

const STOP = new Set(
  (
    "the and for with that this they them their you your she her his him are was were has have had will would can could " +
    "not but any all who what when where which how one two three into from then than there here its it's our out also " +
    "only each every more most some such very just about after before over under same other being been does did doing first " +
    "never always don't caller callers patient patients practice clinic call calls ask asks tell say says " +
    "los las del una uno por para con que como pero sus nos ella siempre nunca paciente pacientes clinica llamada"
  ).split(" "),
);
const plain = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
/** a sentence's content words, each cut to its first five letters (so "booked" meets "books", "offers" meets "offer"). */
export function stems(s: string): Set<string> {
  return new Set(
    (plain(s).match(/[a-z0-9']{3,}/g) ?? [])
      .filter((w) => !STOP.has(w))
      .map((w) => w.replace(/'s$/, "").replace(/(?<=\w{3})(ing|ed|es|s)$/, "").slice(0, 5)),
  );
}

const NEG = /\b(never|not|no|don't|do not|doesn't|stop|avoid|without|nunca|jamas|deja de|evita|sin)\b/;
/** a condition's own "not" ("If they do not know the treatment, offer a check-up") is not what the sentence asks. */
const CONDITION = /\b(if|unless|when|si|cuando)\b[^,]*,/g;
const negative = (s: string) => NEG.test(plain(s).replace(CONDITION, " "));
/** what a "never" forbids: the first content word after it ("Never make up a free time" forbids "make"). */
function forbids(s: string): string | undefined {
  const m = NEG.exec(plain(s).replace(CONDITION, " "));
  if (!m) return undefined;
  return [...stems(plain(s).replace(CONDITION, " ").slice(m.index + m[0].length))][0];
}
const CHANGE = /\b(instead|rather than|no longer|any ?more|from now|en vez de|en lugar de|ya no|a partir de ahora)\b/;
const NUMS: Record<string, string> = { one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", uno: "1", una: "1", dos: "2", tres: "3", cuatro: "4", cinco: "5", seis: "6" };
const numbers = (s: string) => new Set((plain(s).match(/\b(\d+|one|two|three|four|five|six|uno|una|dos|tres|cuatro|cinco|seis)\b/g) ?? []).map((w) => NUMS[w] ?? w));

/** a line cut into its clauses, each with its own sense ("Ask what kind of visit they need, never why" is two). */
function clauses(text: string): string[] {
  return text
    .split(/(?<=[.;:!?])\s+|,\s+(?=(?:never|not|but|nunca|pero)\b)/i)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** shared content words that make two sentences about the same thing. */
const MIN_SHARED = 2;

/**
 * a learning against every line: the first conflict wins (it must reach the person), then a change, then the
 * best-agreeing line; with no line about the same thing it fits and touches none.
 */
export function learningFit(learning: string, lines: FitLine[]): Fit {
  const read = { objectives: 0, plan: 0, blueprint: 0 } as Record<FitSource, number>;
  for (const l of lines) read[l.source]++;
  const mine = stems(learning);
  const neg = negative(learning);
  const changes = CHANGE.test(plain(learning));
  const myNums = numbers(learning);
  type Hit = { line: FitLine; clause: string; n: number };
  let conflict: Hit | undefined;
  let update: Hit | undefined;
  let agree: Hit | undefined;
  for (const line of lines) {
    for (const c of clauses(line.text)) {
      const theirs = stems(c);
      const n = [...mine].filter((w) => theirs.has(w)).length;
      // a short "never" clause ("nunca por qué ni qué le pasa") has one content word: that word, when it is what it forbids, is enough
      if (n < Math.min(MIN_SHARED, theirs.size)) continue;
      if (negative(c) !== neg) {
        // a "never" line is broken only by a learning that does the very thing it forbids (its first word after "never")
        const verb = neg ? undefined : forbids(c);
        if (verb && !mine.has(verb)) continue;
        if (!conflict || n > conflict.n) conflict = { line, clause: c, n };
        continue;
      }
      const nums = numbers(c);
      const otherNumber = nums.size > 0 && myNums.size > 0 && [...myNums].some((x) => !nums.has(x));
      if (changes || otherNumber) {
        if (!update || n > update.n) update = { line, clause: c, n };
        continue;
      }
      if (!agree || n > agree.n) agree = { line, clause: c, n };
    }
  }
  if (conflict) return { verdict: "conflicts", line: conflict.line, clause: conflict.clause, read };
  if (update) return { verdict: "needs-update", line: update.line, clause: update.clause, read };
  return { verdict: "fits", ...(agree ? { line: agree.line, clause: agree.clause } : {}), read };
}

const SOURCE_NAME: Record<FitSource, string> = { objectives: "her objectives", plan: "her plan", blueprint: "the Blueprint" };
const quote = (t: string) => {
  const s = t.replace(/[.;:,]+$/, "");
  return `"${s.length > 140 ? `${s.slice(0, 137)}...` : s}"`;
};

/** the card's one line for a fit: the verdict, where, the line it touches, and what to do. */
export function fitText(f: Fit): string {
  const read = `read ${f.read.objectives} objective${f.read.objectives === 1 ? "" : "s"}, ${f.read.plan} plan line${f.read.plan === 1 ? "" : "s"}, ${f.read.blueprint} Blueprint line${f.read.blueprint === 1 ? "" : "s"}`;
  if (!f.line) return `Fits: it touches none of her objectives, her plan or the Blueprint, and goes against none (${read}).`;
  const touched = f.clause ?? f.line.text;
  const at = `${SOURCE_NAME[f.line.source]}, ${f.line.where}: ${quote(touched)}`;
  if (f.verdict === "fits") return `Fits ${at}.`;
  if (f.verdict === "conflicts") return `Conflicts with ${at}. Reject it, or change that line first.`;
  return `Needs ${SOURCE_NAME[f.line.source]} updated, ${f.line.where}: ${quote(touched)}. If you approve it, change that line too.`;
}
