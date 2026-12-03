import fs from "node:fs";
import path from "node:path";

/**
 * One place for objectives, one place for key results (the owner: "There should be
 * one place with the objectives and one place with the key results, and the key results are linked to an objective each").
 *
 *   docs/pursuits.json     `pursuits[]`    every objective, one entry each
 *   docs/key-results.json  `keyResults[]`  every key result, one entry each; `objective` = the id of the one objective it
 *                                          hangs from, `id` its own stable id inside it
 *
 * The console reads both only through this module (scripts/objectives_store.py is the same for the scripts). An
 * objective's card (its entry plus its key results, the shape the screens build from) and its own checks (its key results
 * that carry `from`, the old `lines`) are views made here in memory, never stored twice.
 */
export const OBJECTIVES_FILE = "docs/pursuits.json";
export const KEY_RESULTS_FILE = "docs/key-results.json";
const LINE_FIELDS = ["from", "check", "target", "decides", "repo", "spine", "ids", "first", "labelWas", "addedBy", "alsoDoneMeans", "product", "light"] as const;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

const cache = new Map<string, { mo: number; mk: number; objectives: Obj; keyResults: Obj[] }>();
const mtime = (f: string) => {
  try {
    return fs.statSync(f).mtimeMs;
  } catch {
    return 0;
  }
};

/** both tables of one checkout, re-read when either file changes (one stat each per call). */
export function readTables(home: string): { objectives: Obj; keyResults: Obj[] } | undefined {
  const fo = path.join(home, OBJECTIVES_FILE);
  const fk = path.join(home, KEY_RESULTS_FILE);
  const mo = mtime(fo);
  const mk = mtime(fk);
  if (!mo) return undefined;
  const hit = cache.get(home);
  if (hit && hit.mo === mo && hit.mk === mk) return hit;
  let objectives: Obj;
  try {
    const o = JSON.parse(fs.readFileSync(fo, "utf8")) as unknown;
    objectives = isObj(o) ? o : {};
  } catch {
    return undefined;
  }
  let keyResults: Obj[] = [];
  try {
    const k = JSON.parse(fs.readFileSync(fk, "utf8")) as unknown;
    keyResults = isObj(k) && Array.isArray(k.keyResults) ? (k.keyResults as unknown[]).filter(isObj) : [];
  } catch {
    /* no key results file: none */
  }
  const e = { mo, mk, objectives, keyResults };
  cache.set(home, e);
  return e;
}

/** the two files' change marks, for a kept answer's signature. */
export const tablesSignature = (home: string | undefined | null) => (home ? `${OBJECTIVES_FILE}@${mtime(path.join(home, OBJECTIVES_FILE))}|${KEY_RESULTS_FILE}@${mtime(path.join(home, KEY_RESULTS_FILE))}` : "none");

const strip = (k: Obj): Obj => {
  const { objective: _o, ...rest } = k;
  return rest;
};

/** one objective's key results, in order (each without its `objective`). */
export function keyResultsOf(home: string, id: string): Obj[] {
  return (readTables(home)?.keyResults ?? []).filter((k) => k.objective === id).map(strip);
}

const retiredOf = (o: Obj): Obj[] => {
  const r = o.retired;
  return isObj(r) && Array.isArray(r.objectives) ? (r.objectives as unknown[]).filter(isObj) : [];
};

/** one objective as one object: its entry plus `keyResults`; undefined when there is no such objective. */
export function objectiveCard(home: string | undefined, id: string): Obj | undefined {
  if (!home || !/^[\w-]{1,80}$/.test(id)) return undefined;
  const t = readTables(home);
  if (!t) return undefined;
  const all = [...(Array.isArray(t.objectives.pursuits) ? (t.objectives.pursuits as unknown[]).filter(isObj) : []), ...retiredOf(t.objectives)];
  const p = all.find((x) => x.id === id);
  if (!p) return undefined;
  return { ...p, keyResults: keyResultsOf(home, id) };
}

/** the card as JSON text: what the screens' builders parse (parseScorecardFile). */
export function objectiveCardText(home: string | undefined, id: string): string | undefined {
  // TRANSITION (until the data has moved): a checkout not yet moved still has its card file; removed once it has
  if (home && /^[\w-]{1,80}$/.test(id) && !mtime(path.join(home, KEY_RESULTS_FILE))) {
    try {
      return fs.readFileSync(path.join(home, "docs/scorecards", `${id}.json`), "utf8");
    } catch {
      return undefined;
    }
  }
  const c = objectiveCard(home, id);
  return c ? JSON.stringify(c) : undefined;
}

/** the objective's own checks (the old `lines`): its key results that carry `from`. */
export function linesOf(krs: Obj[]): Obj[] {
  return krs.flatMap((k) => {
    if (typeof k.label !== "string" || !k.label.trim() || typeof k.from !== "string" || !k.from) return [];
    const out: Obj = { label: k.label };
    for (const f of LINE_FIELDS) if (k[f] !== undefined) out[f] = k[f];
    return [out];
  });
}

/**
 * the objectives document as text, each objective with its own checks joined in from the key results table (in memory
 * only): what parsePursuits reads. Undefined when the checkout has no objectives file.
 */
export function readObjectivesText(home: string | undefined | null): string | undefined {
  if (!home) return undefined;
  // TRANSITION (until the data has moved): a checkout not yet moved still keeps `lines` in its objectives file; removed once it has
  if (!mtime(path.join(home, KEY_RESULTS_FILE))) {
    try {
      return fs.readFileSync(path.join(home, OBJECTIVES_FILE), "utf8");
    } catch {
      return undefined;
    }
  }
  const t = readTables(home);
  if (!t) return undefined;
  const by = new Map<string, Obj[]>();
  for (const k of t.keyResults) {
    const id = typeof k.objective === "string" ? k.objective : "";
    if (!by.has(id)) by.set(id, []);
    by.get(id)!.push(k);
  }
  const pursuits = Array.isArray(t.objectives.pursuits) ? (t.objectives.pursuits as unknown[]) : [];
  return JSON.stringify({ ...t.objectives, pursuits: pursuits.map((p) => (isObj(p) ? { ...p, lines: linesOf(by.get(String(p.id)) ?? []) } : p)) });
}
