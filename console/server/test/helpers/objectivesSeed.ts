import fs from "node:fs";
import path from "node:path";
import { KEY_RESULTS_FILE, OBJECTIVES_FILE } from "../../src/objectivesStore.js";

/**
 * Tests only: write a checkout's objectives in the one shape from fixture data given the old way
 * (an objective's `lines` in docs/pursuits.json, its card {..., keyResults} in docs/scorecards/<id>.json), with the
 * same move as scripts/objectives_store.py seed: the card's fields onto the objective's entry, its key results into
 * docs/key-results.json with `objective`, each line onto the key result of the same label (else a new one) with `from`.
 * An objective's old `plan` pointer ({repo, path} to a campaign plan) is written as `campaignPlan`.
 */
type Obj = Record<string, unknown>;
const LINE_FIELDS = ["from", "check", "target", "decides", "repo", "spine", "ids", "first", "labelWas", "addedBy", "alsoDoneMeans", "product", "light"];
const norm = (s: unknown) => String(s ?? "").toLowerCase().split(/\s+/).filter(Boolean).join(" ");

/** the two files' texts, by their paths in a checkout (for a fixture map such as makeRepo's). */
export function objectiveFiles(doc: Obj | Obj[], cards: Record<string, Obj> = {}): Record<string, string> {
  const o: Obj = Array.isArray(doc) ? { pursuits: doc } : structuredClone(doc);
  const out: Obj[] = [];
  const retired = o.retired && typeof o.retired === "object" && Array.isArray((o.retired as Obj).objectives) ? ((o.retired as Obj).objectives as Obj[]) : [];
  const all = [...(Array.isArray(o.pursuits) ? (o.pursuits as Obj[]) : []), ...retired];
  for (const p of all) {
    const id = String(p.id ?? "");
    const pl = p.plan as Obj | undefined;
    if (pl && typeof pl === "object" && typeof pl.repo === "string" && typeof pl.path === "string") {
      p.campaignPlan = pl;
      delete p.plan;
    }
    const lines = Array.isArray(p.lines) ? (p.lines as Obj[]) : [];
    delete p.lines;
    const card = cards[id] ?? {};
    for (const [k, v] of Object.entries(card)) if (k !== "keyResults") p[k] = v;
    const krs = (Array.isArray(card.keyResults) ? (card.keyResults as Obj[]) : []).map((k) => ({ ...k }));
    for (const ln of lines) {
      if (!ln || typeof ln.label !== "string" || !ln.label) continue;
      let k = krs.find((x) => norm(x.label) === norm(ln.label)) ?? (ln.check ? krs.find((x) => x.check && x.check === ln.check) : undefined);
      if (!k) {
        k = { label: ln.label };
        krs.push(k);
      }
      for (const f of LINE_FIELDS) if (ln[f] !== undefined && k[f] === undefined) k[f] = ln[f];
      if (k.from === undefined) k.from = ln.check ? "check" : (ln.from ?? "check");
    }
    const seen = new Set<string>();
    for (const k of krs) {
      let kid = typeof k.id === "string" && k.id ? k.id : "";
      if (!kid || seen.has(kid)) {
        const base = norm(k.label).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "") || "key-result";
        kid = base;
        for (let n = 2; seen.has(kid); n++) kid = `${base}-${n}`;
        k.id = kid;
      }
      seen.add(kid);
      out.push({ objective: id, ...k });
    }
  }
  return { [OBJECTIVES_FILE]: JSON.stringify(o, null, 1), [KEY_RESULTS_FILE]: JSON.stringify({ keyResults: out }, null, 1) };
}

/** write them into a checkout folder. */
export function seedObjectives(home: string, doc: Obj | Obj[], cards: Record<string, Obj> = {}): void {
  fs.mkdirSync(path.join(home, "docs"), { recursive: true });
  for (const [rel, text] of Object.entries(objectiveFiles(doc, cards))) fs.writeFileSync(path.join(home, rel), text);
}
