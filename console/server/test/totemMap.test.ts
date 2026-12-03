import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MAP_HEAD, MAP_RULE, chaptersNamed, mapSection, productFor, readMaps, sameRepoName, sectionOf, totemView } from "../src/totemMap.js";
import { workerBriefRules } from "../src/cycle/prompts.js";
import { seedObjectives } from "./helpers/objectivesSeed.js";

// root L-77: the map is data the personas read and the screens show (one file per product in docs/totems/).
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "totems-"));
fs.mkdirSync(path.join(dir, "home/docs/totems"), { recursive: true });
fs.mkdirSync(path.join(dir, "w/data"), { recursive: true });
fs.writeFileSync(path.join(dir, "w/data/product.md"), "# P\n\n## How much it costs\n\n- Hosted: 9 a month\n\n## How you get it\n\nsign in\n");
const write = (f: string, v: unknown) => fs.writeFileSync(path.join(dir, "home/docs/totems", f), JSON.stringify(v));
write("every-product.json", { chapters: { shared: ["Inbox"] }, statement: "Each product's data graph is the known map its personas read from at the start and write back to at the end.", totems: [{ id: "inbox", name: "Inbox", shape: "table", tab: "inbox", lives: { note: "Waiting on" } }], grows: [{ name: "Epics", from: "his words", lives: "docs/spines/" }] });
write("b.json", { product: "beta", name: "Beta", order: 2, repos: ["home"], objectives: ["beta-live"], totems: [{ id: "plan", name: "Marketing plan", shape: "page", tab: "plan", lives: { repo: "w", path: "plan.md", section: "Plan" } }] });
write("a.json", { product: "alpha", name: "Alpha", order: 1, repos: ["w"], objectives: ["alpha-live"], totems: [
  { id: "marketing-plan", name: "Marketing plan", shape: "page", tab: "plan", lives: { repo: "w", path: "docs/spines/r.md", section: "Plan" }, read: "the offer", write: "a section a test changed" },
  { id: "pricing", name: "Pricing", shape: "page", tab: "pricing", lives: { repo: "w", path: "data/product.md", section: "How much it costs" } },
  { id: "missing", name: "Missing", shape: "page", tab: "missing", lives: { repo: "w", path: "data/none.md" } },
  { id: "launch-board", name: "Launch board", shape: "table", tab: "launch", lives: { board: "alpha" } },
  { id: "bad", name: "Bad", shape: "blob", tab: "x", lives: {} },
], wheel: { tabs: [
  { id: "plan", label: "Plan", kind: "data", shows: ["marketing-plan"], holds: "The plan.", lives: "w plan", writes: ["Ticket worker"] },
  { id: "inbox", label: "Inbox", kind: "engine", shows: ["inbox"], holds: "What waits on him.", lives: "spines", writes: ["Delivery Manager"] },
  { id: "notes", label: "Notes", kind: "data", shows: [], holds: "Loose notes.", lives: "w notes.md", writes: ["You", "Ticket worker"] },
] } });
write("c.json", { product: "gamma", name: "Gamma", order: 3, repos: [], objectives: ["gamma-live"], totems: [{ id: "marketing-plan", name: "Marketing plan", shape: "page", tab: "plan", lives: { plan: "its objective's plan entry" } }] });
write("e.json", { product: "eps", name: "Eps", order: 5, repos: [], objectives: ["eps-live", "eps-two"], totems: [{ id: "plan", name: "Plan", shape: "page", tab: "plan", lives: { wheelPlan: "each objective's own" } }] });
write("d.json", { product: "delta", name: "Delta", order: 4, repos: [], objectives: ["delta-live"], totems: [{ id: "marketing-plan", name: "Marketing plan", shape: "page", tab: "plan", lives: { plan: "its objective's plan entry" } }] });
seedObjectives(path.join(dir, "home"), { version: 1, pursuits: [
  { id: "gamma-live", name: "Gamma live", greenWhen: "live", plan: { repo: "w", path: "docs/spines/camp.md" } },
  { id: "delta-live", name: "Delta live", greenWhen: "live" },
  { id: "eps-two", name: "Eps two", greenWhen: "live" },
  { id: "beta-new", name: "Beta: Get a new thing", greenWhen: "live" },
  { id: "by-field", name: "Plain name", product: "gamma", greenWhen: "live" },
] }, { "eps-two": { keyResults: [], plan: { line: "Green by Friday", steps: [{ kr: 1, step: "Ship it", owner: "Ticket worker", by: "2026-11-28" }] } } });
const maps = readMaps(path.join(dir, "home"));
const repoDir = (r: string) => path.join(dir, r);

describe("the product map", () => {
  it("reads every product in its order, keeps only well-formed totems", () => {
    expect(maps.products.map((p) => p.product)).toEqual(["alpha", "beta", "gamma", "delta", "eps"]);
    expect(maps.products[0].totems.map((t) => t.id)).toEqual(["marketing-plan", "pricing", "missing", "launch-board"]);
    expect(maps.statement).toMatch(/read from at the start and write back to at the end/);
  });
  it("a marketing plan totem points where its objective's plan entry points, one source with the Plan tab", () => {
    const g = maps.products.find((p) => p.product === "gamma")!.totems[0];
    expect(g.lives).toEqual({ repo: "w", path: "docs/spines/camp.md", section: "Plan", plan: true });
    const d = maps.products.find((p) => p.product === "delta")!.totems[0];
    expect(d.lives.note).toMatch(/no plan named yet/);
    expect(mapSection(maps, maps.products.find((p) => p.product === "gamma"))).toContain("w docs/spines/camp.md § Plan (its objective's campaignPlan entry in docs/pursuits.json)");
  });
  it("a wheel's plan totem is each objective's own plan in its key results file, never a campaign's marketing plan", () => {
    const e = maps.products.find((p) => p.product === "eps")!.totems[0];
    expect(e.lives.wheelPlan).toBe(true);
    expect(e.lives.note).toMatch(/docs\/key-results\.json/);
    expect(e.lives.note).toMatch(/written for eps-two$/);
    expect(mapSection(maps, maps.products.find((p) => p.product === "eps"))).not.toMatch(/marketing/i);
  });
  it("picks the product by objective, then by repo", () => {
    expect(productFor(maps, { objective: "beta-live", repo: "w" })?.product).toBe("beta");
    expect(productFor(maps, { repo: "w" })?.product).toBe("alpha");
    expect(productFor(maps, { repo: "nowhere" })).toBeUndefined();
    // an objective no map file lists takes the product its own name says (`Product: goal`), else its product field,
    // never the repo's product: a wake never gets another app's chapters
    expect(productFor(maps, { objective: "beta-new", repo: "w" })?.product).toBe("beta");
    expect(productFor(maps, { objective: "by-field", repo: "w" })?.product).toBe("gamma");
    // a milestone carries the full name; the map files carry the short one
    expect(productFor(maps, { repo: "Owner/w" })?.product).toBe("alpha");
    // a missing repo name is no match, never a throw (a throw dropped the whole map from a wake)
    expect(sameRepoName(undefined, "w")).toBe(false);
  });
  it("the wake section names exactly the app's chapters, its tabs in screen order, and nothing else", () => {
    const s = mapSection(maps, productFor(maps, { objective: "alpha-live" }));
    expect(s.startsWith(MAP_HEAD)).toBe(true);
    expect(chaptersNamed(s)).toEqual(["Plan", "Inbox", "Notes"]);
    expect(s).toContain("Its 3 chapters, one tab each");
    expect(s).toContain("Its own: Plan, Notes; the rest are shared by every product.");
    expect(s).toContain("- Plan (its own): The plan. Lives: w docs/spines/r.md § Plan. Read: the offer. Write back: a section a test changed.");
    expect(s).toContain("- Inbox (shared): What waits on him. Lives: Waiting on. Write back: Delivery Manager.");
    // a chapter showing no node says where it lives in its tab's own words
    expect(s).toContain("- Notes (its own): Loose notes. Lives: w notes.md. Write back: You, Ticket worker.");
    // nodes no tab shows are not chapters: never named
    expect(s).not.toMatch(/Pricing|Launch board|Missing/);
    expect(s).toMatch(/Start: read every chapter/);
    expect(s).toMatch(/End: write what you learned or changed back/);
    expect(mapSection(maps, undefined)).toBe("");
  });
  it("a product with no tabs yet names no chapters, only its places", () => {
    const s = mapSection(maps, maps.products.find((p) => p.product === "beta"));
    expect(chaptersNamed(s)).toEqual([]);
    expect(s).toContain("has no chapter tabs yet");
    expect(s).toContain("- Marketing plan (page): w plan.md § Plan.");
  });
  it("every worker brief carries the map rule second, right after the objectives", () => {
    expect(workerBriefRules()[1]).toBe(MAP_RULE);
    expect(MAP_RULE).toContain("scripts/totems.py for");
  });
});

describe("a totem's tab content", () => {
  it("a page totem is its section only", () => {
    const v = totemView({ maps, product: "alpha", totem: "pricing", repoDir })!;
    expect(v.empty).toBe(false);
    expect(v.markdown).toBe("- Hosted: 9 a month");
  });
  it("a totem with nothing written yet is shown empty, with where it will live", () => {
    const v = totemView({ maps, product: "alpha", totem: "missing", repoDir })!;
    expect(v.empty).toBe(true);
    expect(v.where).toBe("w data/none.md");
  });
  it("a launch board totem is its lights", () => {
    const v = totemView({ maps, product: "alpha", totem: "launch-board", repoDir, board: () => ({ products: [{ id: "alpha", lights: [{ label: "Site up", state: "green" }] }] }) })!;
    expect(v.rows).toEqual([["Site up", "green", ""]]);
  });
  it("an unknown product or totem is not found", () => {
    expect(totemView({ maps, product: "alpha", totem: "nope", repoDir })).toBeNull();
    expect(totemView({ maps, product: "zzz", totem: "pricing", repoDir })).toBeNull();
  });
  it("sectionOf stops at the next heading", () => {
    expect(sectionOf("## A\na\n## B\nb", "A")).toBe("a");
  });
});

// the map every wake reads and the tabs every screen draws come from one list; this fails when they disagree.
describe("the real map files: each wake's chapters are exactly its app's tabs", () => {
  const home = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../../..");
  const real = readMaps(home);
  const files = fs.readdirSync(path.join(home, "docs/totems")).filter((f) => f.endsWith(".json") && f !== "every-product.json");
  it("reads every product file", () => {
    expect(real.products.length).toBe(files.length);
    expect(real.shared?.length).toBeGreaterThan(0);
  });
  for (const f of files) {
    const raw = JSON.parse(fs.readFileSync(path.join(home, "docs/totems", f), "utf8")) as { product: string; wheel?: { tabs?: { label: string }[] } };
    it(`${raw.product}: the wake map names exactly its tabs`, () => {
      const p = real.products.find((x) => x.product === raw.product)!;
      expect(chaptersNamed(mapSection(real, p))).toEqual((raw.wheel?.tabs ?? []).map((t) => t.label));
      // every shared chapter is on every app with tabs, in its order
      if (p.tabs.length) expect(p.tabs.map((t) => t.label).filter((l) => real.shared!.includes(l))).toEqual(real.shared);
    });
  }
});
