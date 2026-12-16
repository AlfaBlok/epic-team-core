import fs from "node:fs";
import path from "node:path";
import { SCORECARD_DIR } from "./scorecards.js";

/**
 * an EpicTeam objective's Blueprint chapter, the build-out's twin of the social product's message house. His words,
 * 28 Nov 12:47Z (Log/2026-11-28.md#^e-497258): "for Epic Team, in the chapters, we need to have like some hard truths about
 * the project we're building. Know some like basic blueprints, just like we have a messaging pillar for the ...
 * campaigns". One file per objective among its chapter pages, docs/scorecards/blueprints/<objective id>.md, in two parts:
 * `## Hard truths` (what stays true whatever we build) and `## Blueprint` (the parts of what is being built), each a list.
 */
export const BLUEPRINT_PARTS = ["Hard truths", "Blueprint"] as const;
export type SectionLabel = { heading: string; label: "live" | "in progress" | "planned"; why: string; gaps?: string[] };
export type BlueprintRead = { line: string; deviations: { gap: string; claim: string; section: string | null; verdict?: string }[] };
/** one ticket under a gap, as it stands right now: its state in plain words, a worker running on it now, its last change. */
export type GapTicket = { code: string; state: "in work" | "in your review" | "not started" | "waiting" | "parked" | "closed" | "not found"; worker: boolean; last?: { text: string; at: string } };
/**
 * one gap, is it moving (his note 15 Dec on the blueprint labels: "having a ticket attached, but is the ticket itself moving? ... Is shit
 * moving forward? Yes or no man?"). `status`: moving (a worker on it now, or its open ticket changed in the last day), you
 * (it waits on your review or your decision), still (an open ticket nobody touched for a day), hollow (its ticket closed,
 * the gap is still open), none (no ticket at all). `decision`: the one exact question for him, or null: none.
 */
export type GapMotion = { gap: string; name: string; status: "moving" | "you" | "still" | "hollow" | "none"; decision: string | null; ask?: string; tickets: GapTicket[] };
export type BlueprintMotion = { at: string; answer: "yes" | "partly" | "no"; counts: Record<GapMotion["status"], number>; gaps: GapMotion[]; closed?: { gap: string; name: string }[] };
export type MotionDeps = {
  tickets: { repo: string; id: string; status: string | null; state?: string | null; owner: string | null; last_moved: string | null }[];
  /** a worker running right now on this ticket (its claim names a running run, or a running run names the row) */
  running: (code: string, owner: string | null) => boolean;
  /** the newest commit naming the row: what changed and when */
  lastStep: (repo: string, code: string) => { text: string; at: string } | undefined;
  now?: number;
};
export type Blueprint = {
  path: string;
  present: boolean;
  what?: string;
  truths: string[];
  parts: string[];
  engine?: { path: string; text: string; own?: true; phones?: string[]; sections?: SectionLabel[]; read?: BlueprintRead; motion?: BlueprintMotion };
};
/** the engine's own blueprint, how every app is built, shown under each objective's own (one chapter, one file). */
export const ENGINE_BLUEPRINT = "docs/blueprint/README.md";

const ID = /^[\w-]{1,80}$/;
/**
 * One text (his note, 3 Dec: "do we have one single line of knowledge for this? where is it?"): an
 * objective whose blueprint IS the engine's (the Kernel) keeps a one-line file `See: docs/blueprint/README.md`, so there
 * is one text, never two. Its tab then shows that text whole, as its own, and nothing beside it.
 */
const SEE = /^See: (docs\/blueprint\/README\.md)\s*$/m;
export const blueprintRel = (id: string) => `${SCORECARD_DIR}/blueprints/${id}.md`;

export function parseBlueprint(text: string, rel: string): Blueprint {
  const parts = new Map<string, string>();
  const re = /^## (.+)\n([\s\S]*?)(?=^## |(?![\s\S]))/gm;
  for (let m = re.exec(text); m; m = re.exec(text)) parts.set(m[1].trim(), m[2].trim());
  const bullets = (s?: string) => (s ?? "").split("\n").filter((l) => l.startsWith("- ")).map((l) => l.slice(2).trim());
  // the line under the title: what is being built, in one sentence
  const what = /^# .+\n+([^#\n-][^\n]*)/m.exec(text)?.[1]?.trim();
  return { path: rel, present: true, ...(what ? { what } : {}), truths: bullets(parts.get(BLUEPRINT_PARTS[0])), parts: bullets(parts.get(BLUEPRINT_PARTS[1])) };
}

/** an objective's blueprint from the checkout that holds its key results; undefined for an id that is not one. */
export function readBlueprint(dir: string | undefined, id: string, deps?: MotionDeps): Blueprint | undefined {
  if (!ID.test(id)) return undefined;
  const rel = blueprintRel(id);
  if (!dir) return { path: rel, present: false, truths: [], parts: [] };
  let engine: Blueprint["engine"];
  try {
    engine = { path: ENGINE_BLUEPRINT, text: fs.readFileSync(path.join(dir, ENGINE_BLUEPRINT), "utf8") };
    const phones = phoneTwins(dir);
    if (phones.length) engine.phones = phones;
    Object.assign(engine, sectionLabels(dir));
  } catch {
    engine = undefined;
  }
  try {
    const text = fs.readFileSync(path.join(dir, rel), "utf8");
    if (engine && SEE.exec(text)?.[1] === engine.path) {
      const motion = deps ? blueprintMotion(dir, deps) : undefined;
      return { ...parseBlueprint(engine.text, engine.path), engine: { ...engine, own: true, ...(motion ? { motion } : {}) } };
    }
    return { ...parseBlueprint(text, rel), ...(engine ? { engine } : {}) };
  } catch {
    return { path: rel, present: false, truths: [], parts: [], ...(engine ? { engine } : {}) };
  }
}

/** where the labels live: written four times a day by scripts/blueprint_gaps.py with the gaps they are read from. */
export const GAPS_FILE = "docs/blueprint/gaps.json";
const LABELS = new Set(["live", "in progress", "planned"]);
/**
 * each section's label, live, in progress or planned, and the read "delivering, or did we deviate, and where" (his
 * ask 15 Dec: "can we mark ... its section with a label that says whether this is live, this is pl[anned]"). Read
 * from gaps.json, never typed in the text; a file missing or unreadable gives no labels, never a wrong one.
 */
export function sectionLabels(dir: string): { sections?: SectionLabel[]; read?: BlueprintRead } {
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(dir, GAPS_FILE), "utf8")) as { sections?: unknown; read?: unknown };
    const sections = (Array.isArray(doc.sections) ? doc.sections : [])
      .filter((s): s is SectionLabel => !!s && typeof s.heading === "string" && LABELS.has(s.label) && typeof s.why === "string")
      .map(({ heading, label, why, gaps }) => ({ heading, label, why, ...(Array.isArray(gaps) && gaps.length ? { gaps: gaps.filter((g): g is string => typeof g === "string") } : {}) }));
    const r = doc.read as BlueprintRead | undefined;
    const read = r && typeof r.line === "string" ? { line: r.line, deviations: Array.isArray(r.deviations) ? r.deviations : [] } : undefined;
    return { ...(sections.length ? { sections } : {}), ...(read ? { read } : {}) };
  } catch {
    return {};
  }
}

const CLOSED_STATUS = /^(done|dropped|superseded|cancel|closed|folded|moved|dismissed|retired)/i;
const DAY_MS = 86_400_000;
/** a ticket's status line in plain words. */
export function ticketState(status: string | null | undefined): GapTicket["state"] {
  const s = (status ?? "").trim().toLowerCase();
  if (!s) return "not found";
  if (CLOSED_STATUS.test(s)) return "closed";
  if (/^parked/.test(s) || /snoozed until/.test(s)) return "parked";
  if (/^review\b/.test(s)) return "in your review";
  if (/^(blocked|stuck|failed|needs|waiting|held)\b/.test(s)) return "waiting";
  if (/^(draft|ready|backlog|todo|open|planned|proposed|queued)\b/.test(s)) return "not started";
  return "in work";
}

/**
 * each gap of gaps.json and whether its ticket is moving right now, read at the moment the tab opens: the ticket index for
 * the ticket's state, the console's running runs for a worker, the newest commit naming the row for its last change.
 */
export function gapMotion(gaps: { id: string; claim?: string; instead?: string; fix?: Record<string, unknown> }[], deps: MotionDeps): BlueprintMotion {
  const now = deps.now ?? Date.now();
  const out: GapMotion[] = [];
  for (const g of gaps) {
    const fix = g.fix ?? {};
    // its plan's ticket, else (his note 16 Dec, "unstick it please") the rows its own status line names, so no gap that names its
    // row reads "nobody on it"
    const ROW = /\b[A-Z][A-Z0-9]*-S\d+\b/g;
    const codes = [...new Set(String(fix.ticket ?? "").match(ROW) ?? (typeof g.instead === "string" ? g.instead.match(ROW) : null) ?? [])];
    const tickets: GapTicket[] = codes.map((code) => {
      const t = deps.tickets.find((x) => x.id.toUpperCase() === code) ?? undefined;
      const state = ticketState(t?.status ?? t?.state);
      const raw = deps.lastStep(t?.repo ?? "", code);
      // plain words (his "plain words only"): the commit's own row codes and run ids cut from what changed
      const plainText = (x: string) => x.replace(/\b(?:E|EPIC-)\d+(?:-[SAG]\d+)?\b[:,]?\s*/g, "").replace(/\brun_[0-9a-f-]{8,}\b/g, "").replace(/\s{2,}/g, " ").replace(/^[\s:;,.-]+/, "").trim();
      const step = raw ? { ...raw, text: plainText(raw.text) || "a change" } : undefined;
      const moved = t?.last_moved ? new Date(/T/.test(t.last_moved) ? t.last_moved : `${t.last_moved}T00:00Z`) : undefined;
      // the newer of the newest commit naming the row and the index's last move, so a change is never missed
      const last = step && (!moved || Date.parse(step.at) >= moved.getTime()) ? step : moved && !Number.isNaN(moved.getTime()) ? { text: `status now: ${plainText(t?.status ?? "").slice(0, 80)}`, at: moved.toISOString() } : step;
      return { code, state, worker: state !== "closed" && deps.running(code, t?.owner ?? null), ...(last ? { last } : {}) };
    });
    const open = tickets.filter((t) => t.state !== "closed" && t.state !== "parked" && t.state !== "not found");
    const recent = (t: GapTicket) => !!t.last && now - Date.parse(t.last.at) <= DAY_MS;
    // the exact question (his "name the exact decision for each gap or none"): the gap's own, else, with its ticket in his
    // review, whether that work makes the gap hold, else none
    const inReview = tickets.filter((t) => t.state === "in your review");
    const plainName = typeof fix.name === "string" ? fix.name : (g.claim ?? g.id);
    const lower = plainName.charAt(0).toLowerCase() + plainName.slice(1);
    // in plain words, about this gap; his card's own question stays on the card (its words name parts he may not know)
    const decision =
      typeof fix.decision === "string"
        ? fix.decision
        : inReview.length
          ? typeof fix.reviewDecision === "string"
            ? `${fix.reviewDecision} Answer on its card in your inbox.`
            : `Does it now hold that ${lower}? Answer yes or no on its card in your inbox.`
          : null;
    let status: GapMotion["status"];
    if (open.some((t) => t.worker) || open.some((t) => t.state !== "in your review" && t.state !== "waiting" && t.state !== "not started" && recent(t))) status = "moving";
    else if (decision) status = "you";
    else if (open.length) status = "still";
    else if (tickets.length) status = "hollow";
    else status = "none";
    const name = typeof fix.name === "string" ? fix.name : (g.claim ?? g.id);
    out.push({ gap: g.id, name, status, decision, ...(typeof fix.ask === "string" && typeof fix.decision === "string" ? { ask: fix.ask } : {}), tickets });
  }
  const counts = { moving: 0, you: 0, still: 0, hollow: 0, none: 0 } as Record<GapMotion["status"], number>;
  for (const g of out) counts[g.status]++;
  const answer = !out.length || counts.moving === out.length ? "yes" : counts.moving === 0 ? "no" : "partly";
  return { at: new Date(now).toISOString(), answer, counts, gaps: out };
}

/** the gaps of gaps.json with their live motion; undefined when the file is missing. */
export function blueprintMotion(dir: string, deps: MotionDeps): BlueprintMotion | undefined {
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(dir, GAPS_FILE), "utf8")) as { gaps?: unknown; closed?: unknown };
    const gaps = Array.isArray(doc.gaps) ? (doc.gaps as { id: string; claim?: string; instead?: string; fix?: Record<string, unknown> }[]).filter((g) => g && typeof g.id === "string") : [];
    // the gaps the team closed, by their plain name: work that moved, beside the work that has not
    const closed = (Array.isArray(doc.closed) ? (doc.closed as { id?: unknown; name?: unknown; plan?: unknown }[]) : [])
      .filter((c) => c && typeof c.id === "string" && typeof c.name === "string")
      .map((c) => ({ gap: c.id as string, name: c.name as string }));
    return { ...gapMotion(gaps, deps), ...(closed.length ? { closed } : {}) };
  } catch {
    return undefined;
  }
}

/**
 * the diagrams with a narrow twin `<name>-phone.<ext>` beside them (his chat 15 Dec: "why is the blueprint
 * section in the kernel objective empty?????"): the tab draws the twin on a phone, so its labels stay readable at 390 px.
 */
export function phoneTwins(dir: string): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(path.join(dir, "docs", "blueprint", "diagrams"));
  } catch {
    return [];
  }
  const have = new Set(names);
  return names.filter((n) => DIAGRAM.test(n) && !/-phone\.(svg|webp)$/.test(n) && have.has(n.replace(/\.(svg|webp)$/, "-phone.$1"))).sort();
}

/** the one blueprint's diagrams, docs/blueprint/diagrams/<name>.svg or .webp (his vn_85fc3d71, 3 Dec: "diagrams in the
 * blueprint that are extremely clear for a human"; his vn_f2be0299: every kernel diagram already made, merged in). */
const DIAGRAM = /^[a-z0-9][a-z0-9-]{0,60}\.(svg|webp)$/;
export function blueprintDiagram(dir: string | undefined, name: string): { body: Buffer; type: string } | undefined {
  const m = DIAGRAM.exec(name);
  if (!dir || !m) return undefined;
  try {
    return { body: fs.readFileSync(path.join(dir, "docs", "blueprint", "diagrams", name)), type: m[1] === "svg" ? "image/svg+xml" : "image/webp" };
  } catch {
    return undefined;
  }
}
