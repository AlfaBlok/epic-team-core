import fs from "node:fs";
import path from "node:path";

/**
 * The Tactics chapter (the owner: "A tactic describes a behavior ... These are things we should not be reinventing each
 * time ... It's more like an available menu of things, and these tactics need certain abilities: is this tactic
 * possible?"). One file in the home repo holds every tactic; each product's Tactics tab shows the ones that name it.
 *
 *   docs/engine/tactics.json (one source) ──▶ GET /api/tactics?product=<name> ──▶ that product's Tactics tab
 *            each tactic names its products          │ each need judged live (Team Browser + repo), 10 min cache
 *
 * The same checks as scripts/tactics.py (session, halted, route, cap, egress, file, code, list, yes, missing), so the
 * tab and the menu page agree. Read only: nothing here writes to a platform.
 */
export const TACTICS_FILE = "docs/engine/tactics.json";
const CACHE_MS = 10 * 60 * 1000;
const EGRESS_NAMES: Record<string, string> = { laptop: "his Mac", phone: "his phone" };

export type Need = { kind: string; what: string; check: string; note?: string };
export type Tactic = { id: string; name: string; behaviour: string; products: string[]; acts: string[]; needs: Need[]; knowHow: { line: string; source: string }[] };
export type TacticsFile = { chapter?: string; chapterHis?: string; tactics: Tactic[] };
export type Now = "yes" | "partly" | "no";
export type JudgedNeed = { kind: string; what: string; ok: boolean | null; why: string };
export type TacticView = Omit<Tactic, "needs"> & { now: Now; reason: string; needs: JudgedNeed[] };
export type TacticsView = { product: string; chapter?: string; readAt: string; reachable: boolean; tactics: TacticView[] };
/** what the Team Browser said: POST /api/acts/social_status and GET /api/health. */
export type LiveState = { social?: any; health?: any };

export function readTactics(homeDir: string | undefined): TacticsFile | null {
  if (!homeDir) return null;
  try {
    const d = JSON.parse(fs.readFileSync(path.join(homeDir, TACTICS_FILE), "utf8"));
    return Array.isArray(d?.tactics) ? d : null;
  } catch {
    return null;
  }
}

const short = (s: string, n = 110) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= n ? t : t.slice(0, n - 1).trimEnd() + "…";
};

/** a list of businesses still to email: rows with an address and no Emailed mark (the same reading as tactics.py). */
function listNeed(root: string, arg: string): [boolean, string] {
  const parts: string[] = [];
  let total = 0;
  for (const rel of arg.split(",")) {
    const f = path.join(root, rel);
    const stem = path.basename(rel).replace(/\.[^.]+$/, "");
    if (!fs.existsSync(f)) {
      parts.push(`${stem} not made yet`);
      continue;
    }
    const lines = fs.readFileSync(f, "utf8").split(/\r?\n/).filter((l) => l.trim());
    const head = splitCsv(lines[0] ?? "");
    const ie = head.indexOf("Email or form"), id = head.indexOf("Emailed");
    const rows = lines.slice(1).map(splitCsv);
    const ready = rows.filter((r) => (r[ie] ?? "").includes("@") && !(r[id] ?? "").trim()).length;
    total += ready;
    parts.push(`${stem}: ${ready} of ${rows.length} not yet emailed`);
  }
  return [total > 0, parts.join(", ")];
}

function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') (cur += '"'), i++;
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") out.push(cur), (cur = "");
    else cur += ch;
  }
  out.push(cur);
  return out;
}

/** [true ok, false missing now, null asked each time], and one plain reason. */
export function judgeNeed(need: Need, state: LiveState, root: string): [boolean | null, string] {
  const at = need.check.indexOf(":");
  const kind = at < 0 ? need.check : need.check.slice(0, at);
  const arg = at < 0 ? "" : need.check.slice(at + 1);
  if (["session", "halted", "route", "cap"].includes(kind)) {
    const [plat, action = ""] = arg.split(":");
    const st = state.social?.status?.[plat];
    if (!st) return [false, "the Team Browser did not answer for this platform"];
    if (kind === "session") {
      const ok = st.session?.session === "ok";
      return [ok, ok ? `signed in as ${st.handle ?? st.as}` : "not signed in"];
    }
    if (kind === "halted") return st.halted ? [false, short(st.halted.reason ?? "stopped")] : [true, "not stopped"];
    if (kind === "route") {
      const r = st.routes?.[action] ?? {};
      const ok = !!r.built && r.route !== "off" && r.route !== "not_possible";
      return [ok, ok ? `built, by ${r.route}` : `not built (${r.route ?? "no route"})`];
    }
    const c = st.caps?.[action] ?? {};
    const today = c.today ?? 0, per = c.per_day ?? 0;
    return [today < per, `${today} of ${per} used today`];
  }
  if (kind === "egress") {
    const eg = state.health?.egress?.egresses ?? {};
    const names = arg.split("|");
    const up = names.filter((n) => eg[n]?.state === "online");
    if (up.length) return [true, up.map((n) => EGRESS_NAMES[n] ?? n).join(" and ") + " online"];
    return [false, names.map((n) => EGRESS_NAMES[n] ?? n).join(" and ") + " offline"];
  }
  if (kind === "file" || kind === "code") {
    const ok = fs.existsSync(path.join(root, arg));
    return [ok, ok ? (kind === "code" ? "built" : "on file") : `${arg} is missing`];
  }
  if (kind === "list") return listNeed(root, arg);
  if (kind === "yes") return [null, need.note ?? "asked once per list, on that list's own card"];
  if (kind === "missing") return [false, need.note ?? "not built"];
  return [false, `unknown check ${need.check}`];
}

/** possible now: no when a hard need is missing, partly when one is asked each time or still to build, else yes. */
export function judge(t: Tactic, state: LiveState, root: string): TacticView {
  const needs = t.needs.map((n) => {
    const [ok, why] = judgeNeed(n, state, root);
    return { kind: n.kind, what: n.what, ok, why, soft: n.kind === "build" && n.check === "missing" };
  });
  const now: Now = needs.some((n) => !n.soft && n.ok === false) ? "no" : needs.some((n) => n.ok !== true) ? "partly" : "yes";
  const missing = needs.filter((n) => n.ok !== true);
  return {
    id: t.id,
    name: t.name,
    behaviour: t.behaviour,
    products: t.products,
    acts: t.acts,
    knowHow: t.knowHow,
    now,
    reason: missing.length ? missing.map((n) => `${n.what.toLowerCase()}: ${n.why}`).join("; ") : "everything it needs is there",
    needs: needs.map(({ soft: _s, ...n }) => n),
  };
}

/** does this tactic fit the product (its name or its id, spaces, dashes and case ignored)? */
export const fits = (t: Tactic, product: string) => {
  const k = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  return t.products.some((p) => k(p) === k(product));
};

export type TacticsOptions = {
  homeDir: () => string | undefined;
  /** the home world's Team Browser: its URL and caller key headers; undefined when this console has none. */
  browser: () => { url: string; headers: Record<string, string> } | undefined;
  fetchImpl?: typeof fetch;
  now?: () => number;
};

export function createTactics(o: TacticsOptions) {
  const f = o.fetchImpl ?? fetch;
  const clock = o.now ?? Date.now;
  let cache: { at: number; state: LiveState; reachable: boolean } | undefined;
  let pending: Promise<{ state: LiveState; reachable: boolean }> | undefined;
  const call = async (b: { url: string; headers: Record<string, string> }, method: string, p: string) => {
    const r = await f(b.url + p, { method, headers: { ...b.headers, "x-team-browser-caller": "tactics chapter (read only)", ...(method === "POST" ? { "content-type": "application/json" } : {}) }, ...(method === "POST" ? { body: "{}" } : {}), signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  };
  const read = async (): Promise<{ state: LiveState; reachable: boolean }> => {
    if (cache && clock() - cache.at < CACHE_MS) return cache;
    pending ??= (async () => {
      const b = o.browser();
      const state: LiveState = {};
      let reachable = !!b;
      if (b) {
        const [social, health] = await Promise.allSettled([call(b, "POST", "/api/acts/social_status"), call(b, "GET", "/api/health")]);
        if (social.status === "fulfilled") state.social = social.value;
        if (health.status === "fulfilled") state.health = health.value;
        reachable = social.status === "fulfilled" || health.status === "fulfilled";
      }
      cache = { at: clock(), state, reachable };
      return cache;
    })().finally(() => (pending = undefined));
    return pending;
  };
  return {
    async view(product: string): Promise<TacticsView | null> {
      const home = o.homeDir();
      const file = readTactics(home);
      if (!file || !home) return null;
      const { state, reachable } = await read();
      const order = { yes: 0, partly: 1, no: 2 } as const;
      const tactics = file.tactics.filter((t) => fits(t, product)).map((t) => judge(t, state, home)).sort((a, b) => order[a.now] - order[b.now]);
      return { product, chapter: file.chapter, readAt: new Date(cache?.at ?? clock()).toISOString(), reachable, tactics };
    },
  };
}
