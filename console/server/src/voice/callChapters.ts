import fs from "node:fs";
import path from "node:path";

/**
 * The chapters of the one objective a call is about, injected at the call's start (the owner, 29 Nov: "an agent
 * that gives us the basic configuration stuff, like the voice ... and then everything else we kind of dynamically inject.
 * It's like for this session, this is your context"). The ElevenLabs agent is a preset (voice, model, pace, language);
 * which objective, its chapters and their contents come per call, so a call never reads another objective's.
 *
 *   docs/totems/<product>.json wheel.tabs ──▶ objectiveChapters(home, id) ──▶ the call's own instructions (per session)
 *
 * The product is the one whose map lists the objective (`objectives`), else the one its name starts with (`EpicTeam: …`).
 */
type Tab = { label?: string; holds?: string };
type ProductFile = { product?: string; name?: string; objectives?: string[]; wheel?: { tabs?: Tab[] } };

/** the chapters whose contents this call already carries (key results, the plan, where we are, his words, asks). */
export const CARRIED = new Set(["Key results", "Plan", "Context", "Inbox"]);

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/** every product file of the home repo that lists chapters (docs/totems/<product>.json with wheel.tabs). */
function chapterProducts(home: string): ProductFile[] {
  try {
    const dir = path.join(home, "docs", "totems");
    return fs
      .readdirSync(dir)
      .filter((n) => n.endsWith(".json"))
      .sort()
      .flatMap((n) => {
        try {
          return [JSON.parse(fs.readFileSync(path.join(dir, n), "utf8")) as ProductFile];
        } catch {
          return [];
        }
      })
      .filter((f) => f.wheel?.tabs?.length);
  } catch {
    return [];
  }
}

/** the product whose chapters an objective has: the one whose map lists it, else the one its name starts with. */
function productOf(withTabs: ProductFile[], id: string, name?: string): ProductFile | undefined {
  const prefix = (name ?? "").split(":")[0].trim().toLowerCase();
  return withTabs.find((f) => (f.objectives ?? []).includes(id)) ?? (prefix ? withTabs.find((f) => (f.name ?? "").toLowerCase() === prefix) : undefined);
}

export function objectiveChapters(home: string | undefined, id: string, name?: string): string {
  if (!home) return "";
  const p = productOf(chapterProducts(home), id, name);
  if (!p) return "";
  const tabs = (p.wheel?.tabs ?? []).filter((t) => t.label);
  return [
    `## This objective's chapters (${tabs.length}, ${p.name ?? p.product}'s, read at this call's start)`,
    "A chapter is a fixed tab of this objective: a part of its knowledge that must exist. You carry the contents of the ones marked carried; for any other, say what it holds and pass his question to the desk. You know only this objective: for another one, offer switch_to.",
    ...tabs.map((t) => `- ${t.label}${CARRIED.has(t.label!) ? " (carried)" : ""}: ${clip((t.holds ?? "").replace(/\s+/g, " ").trim(), 140)}`),
  ].join("\n");
}

/**
 * The Team desk manager sees every objective's chapters (the owner, 29 Nov, call_f096e9a9: "where do you think we have
 * the biggest gap in terms of chapters being fully fleshed?", answered "Chapters aren't on my board"). The desk call's
 * brief carries each product's chapter list once, and per objective, in his order, which of its own chapters hold
 * something and which are empty, so the desk can say where the gaps are and hand him to that objective's manager.
 *
 *   docs/totems/<product>.json wheel.tabs ─┐
 *   his objectives, in his order ──────────┼──▶ deskChapters ──▶ the desk call's brief (per call)
 *   filled(objective, chapter) ────────────┘    (key results, plan, where we are, blueprint: its own content)
 */
export const CHAPTERS_RULE =
  "Chapters: each objective has chapters, the fixed tabs of its knowledge that must exist (Key results, Plan, Context and the others its product lists). You see every objective's chapters in your brief below, and which of its own are filled or empty: never say chapters are not on your board. When he asks where chapters are least fleshed out, answer from that list, his top five first, then offer to switch him to that objective's manager to go into them. An objective whose product lists no chapters yet is a gap: say so plainly.";

/** the chapters whose content is the objective's own (the rest are its product's, shared by its objectives). */
export const OWN_CHAPTERS = ["Key results", "Blueprint", "Plan", "Context"];

export function deskChapters(
  home: string | undefined,
  objectives: { id: string; name: string }[],
  filled: (o: { id: string; name: string }, chapter: string) => string | undefined,
): string {
  if (!home || !objectives.length) return "";
  const withTabs = chapterProducts(home);
  if (!withTabs.length) return "";
  const used = new Map<ProductFile, number>();
  const lines = objectives.map((o, i) => {
    const p = productOf(withTabs, o.id, o.name);
    if (!p) return `${i + 1}. ${o.name}: no chapter list yet (its product has none written): a gap.`;
    used.set(p, (used.get(p) ?? 0) + 1);
    const own = (p.wheel?.tabs ?? []).map((t) => t.label ?? "").filter((l) => OWN_CHAPTERS.includes(l));
    const states = own.map((l) => `${l}: ${filled(o, l) ?? "empty"}`);
    const empty = states.filter((x) => x.endsWith(": empty")).length;
    return `${i + 1}. ${o.name} (${p.name ?? p.product}'s ${(p.wheel?.tabs ?? []).length} chapters): ${states.join(", ")}${empty ? ` (${empty} of ${own.length} of its own empty)` : " (all of its own filled)"}.`;
  });
  const products = withTabs.filter((p) => used.has(p));
  return [
    `# Chapters of every objective (read at this call's start from each product's chapter list)`,
    ...products.map((p) => {
      const tabs = (p.wheel?.tabs ?? []).filter((t) => t.label);
      return `${p.name ?? p.product} objectives have ${tabs.length} chapters: ${tabs.map((t) => `${t.label} (${clip((t.holds ?? "").replace(/\s+/g, " ").trim(), 70)})`).join("; ")}.`;
    }),
    `Each objective's own chapters (${OWN_CHAPTERS.join(", ")}: filled or empty), in his order; the others are its product's, shared:`,
    ...lines,
  ].join("\n");
}
