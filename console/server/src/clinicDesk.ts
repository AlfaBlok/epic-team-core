import fs from "node:fs";
import path from "node:path";
import type { Hono } from "hono";
import type { Clinic } from "./clinicDemo.js";
import type { ClinicWeek } from "./clinicChapters.js";
import { clinicsOfWorkspace, mayRead } from "./clinicWorkspace.js";
import type { FileWrite } from "./clinicFollowUp.js";
import { birthText, parseLearnings } from "./learnings.js";

/**
 * EpicDesk's own screen (the owner's voice note, 4 Dec 2026): "one objective could be handle
 * the front desk ... man the WhatsApp and the telephone ... the key results are things like number of calls missed ...
 * target is zero ... customer satisfaction ... more than four" and "there is this chapter which is ... voice agents".
 *
 *   one EpicDesk account (a workspace)
 *        └─ wheels: one per business, each a clinic file naming this workspace (docs/clinics/<slug>.json `workspace`)
 *             ├─ its objective (the kernel's shape: one objective, its key results; the file's `objective` or
 *             │    "Man the phone and WhatsApp"), key results: missed calls (7 days, target 0), callers' rating (over 4,
 *             │    asked by WhatsApp after a call), and each goal the owner gave on a training call (the file's `objectives`)
 *             ├─ its chapters: Inbox, Voice agents, Customers, Calls, Training
 *             └─ Voice agents: each agent record of this business (docs/agents/<slug>-*.json, scripts/voice_agent.py):
 *                  what she knew and when (made, knowledge built from which chapters, calls taken back, nothing added
 *                  per call), her tools green or not (the daily tool test, docs/agents/tool-check.json)
 *
 * GET /api/tenants/<ws>/desk. Nothing is kept here: every value is read from the repo's files and the clinic server's
 * week (the same week the Monday briefing reads). Recording rules v1 are RECORDING_RULES below, one list (Blueprint).
 */

export type Light = "green" | "amber" | "red" | "none";
export interface DeskKeyResult {
  id: string;
  /** the id of the one objective it hangs from (the kernel's key-results shape). */
  objective: string;
  name: string;
  target: string;
  current: string | null;
  light: Light;
  note?: string;
  /** where its number comes from. */
  from: string;
}
export interface DeskTool {
  name: string;
  /** passed the last tool test; null: not tested. */
  ok: boolean | null;
}
export interface DeskMoment {
  at: string | null;
  what: string;
}
export interface DeskAgent {
  id: string;
  role: string;
  name: string;
  does: string;
  agentId?: string;
  timeline: DeskMoment[];
  tools: DeskTool[];
  testedAt?: string;
  /** the voice and pace the practice picked (the front desk only; the desk manager's is ours). */
  voice?: { id: string | null; speed: number | null };
  /** her Learnings chapter, one line each, oldest first: what she was taught, editable by the practice. */
  learnings?: { text: string; at: string; from: string }[];
}
export interface DeskWheel {
  slug: string;
  name: string;
  receptionist: string;
  objective: { id: string; name: string };
  keyResults: DeskKeyResult[];
  agents: DeskAgent[];
}
export interface RecordingRule {
  id: string;
  rule: string;
  /** on: what she does today; todo: written, not yet built. */
  state: "on" | "todo";
}
export interface DeskView {
  tenant: string;
  business: string;
  wheels: DeskWheel[];
  recording: { version: string; review: string; rules: RecordingRule[] };
}

/** the owner's note e-5d8d25: "what can be recorded? ... let's have a version one, and then we will do a legal review of it". */
export const RECORDING_RULES: DeskView["recording"] = {
  version: "v1, 4 Dec 2026",
  review: "A legal review comes before the first real practice goes live.",
  rules: [
    { id: "say-it", rule: "Her first words say she is an AI and that the practice keeps a written note of the call.", state: "on" },
    { id: "text-only", rule: "We keep what was said as text for 30 days, or the period you pick. Then the words are deleted.", state: "on" },
    { id: "summary", rule: "Each call's summary keeps only the topic, what she could not answer and the next step.", state: "on" },
    { id: "no-health", rule: "She never asks about health, and never writes a symptom into a booking, a summary or a card.", state: "on" },
    { id: "name-on-call", rule: "A caller's name stays on that call only. No customer record is made or changed.", state: "on" },
    { id: "ask-delete", rule: "A caller who asks gets their calls deleted the same day.", state: "todo" },
    { id: "rating", rule: "After a call she may ask for a rating by WhatsApp, once, never more.", state: "todo" },
  ],
};

/** the voices a practice picks from (ElevenLabs' own library, every language through its multilingual model). */
export const DESK_VOICES: { id: string; name: string; sounds: string }[] = [
  { id: "Xb7hH8MSUJpSbSDYk0k2", name: "Alice", sounds: "Clear and warm, British" },
  { id: "EXAVITQu4vr4xnSDxMaL", name: "Sarah", sounds: "Soft and calm" },
  { id: "FGY2WhTYpPnrIDTdsKH5", name: "Laura", sounds: "Bright and quick" },
  { id: "XrExE9yKIg1WjnnlVkGX", name: "Matilda", sounds: "Friendly and even" },
  { id: "JBFqnCBsd6RMkjVDRZzb", name: "George", sounds: "Low and steady, British" },
  { id: "onwK4e9ZLuTAKqWW03F9", name: "Daniel", sounds: "Calm and formal" },
];
/** the paces a practice picks from (ElevenLabs' speed). */
export const DESK_SPEEDS = [
  { speed: 0.9, name: "Slower" },
  { speed: 1, name: "Normal" },
  { speed: 1.1, name: "Faster" },
] as const;

export const DEFAULT_OBJECTIVE = { id: "man-the-phone", name: "Handle the front desk: man the phone and WhatsApp" } as const;

const ROLE: Record<string, { role: string; does: string }> = {
  receptionist: { role: "Front desk", does: "Answers every caller, books, moves and reminds. Only ever talks to your customers." },
  sales: { role: "Sales", does: "Answers people who ask about your services and passes the warm ones to you." },
  setup: { role: "Training line", does: "The line you call to teach the front desk how you work." },
  boss: { role: "Boss side", does: "Shows you what the front desk did, on screen, while you talk." },
};

type Rec = {
  agent?: string;
  agentId?: string;
  adopted?: string;
  built?: { at?: string; docs?: { chapter?: string; chars?: number; from?: string }[] };
  taken?: { at?: string; calls?: number };
  learnings?: string;
};
type ToolCheck = { at?: string; agents?: { agent: string; agentId?: string; at?: string; tools?: Record<string, boolean> }[] };

const readJson = <T>(f: string): T | undefined => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8")) as T;
  } catch {
    return undefined;
  }
};

/** the tool test's last run as the repo keeps it (call_tools_test.py publish). */
export function readToolCheck(home: string | undefined): ToolCheck | undefined {
  return home ? readJson<ToolCheck>(path.join(home, "docs", "agents", "tool-check.json")) : undefined;
}

/** how many lines her Learnings chapter holds, and when it last changed. */
function learningsOf(home: string, name: string | undefined): { lines: number; at: string | null } | undefined {
  if (!name) return undefined;
  const f = path.join(home, "docs", "learnings", "agents", `${name}.md`);
  try {
    const text = fs.readFileSync(f, "utf8");
    const lines = text.split("\n").filter((l) => /^\s*[-*]\s+\S/.test(l)).length;
    return { lines, at: fs.statSync(f).mtime.toISOString() };
  } catch {
    return undefined;
  }
}

/** her Learnings chapter's lines (docs/learnings/agents/<agent>.md), oldest first. */
export function readAgentLearnings(home: string, agent: string): { text: string; at: string; from: string }[] {
  try {
    return parseLearnings(fs.readFileSync(path.join(home, "docs", "learnings", "agents", `${agent}.md`), "utf8")).map((l) => ({ text: l.text, at: l.at, from: l.from }));
  } catch {
    return [];
  }
}

/**
 * the chapter rewritten with the practice's list: a line kept word for word keeps its date, its source and what sits
 * under it (its check, its before and after); a new or edited line is today's, from the practice; a line left out goes.
 */
export function rewriteLearnings(cur: string | undefined, lines: string[], head: string, today: string): string {
  const text = (cur ?? head).replace(/\r\n/g, "\n");
  const at = text.indexOf("\n## Learnings");
  const top = at >= 0 ? text.slice(0, at) + "\n## Learnings\n\n" : `${text.trimEnd()}\n\n## Learnings\n\n`;
  const body = at >= 0 ? text.slice(at + "\n## Learnings".length) : "";
  // each old line with what sits under it
  const blocks: { text: string; raw: string }[] = [];
  for (const l of body.split("\n")) {
    const one = parseLearnings(l)[0];
    if (one) blocks.push({ text: one.text, raw: l });
    else if (/^\s+- /.test(l) && blocks.length) blocks[blocks.length - 1]!.raw += `\n${l}`;
  }
  const clean = (x: string) => x.replace(/\s+/g, " ").replace(/·/g, "-").trim().slice(0, 300);
  const out = lines
    .map(clean)
    .filter(Boolean)
    .map((t) => blocks.find((b) => b.text === t)?.raw ?? `- ${today} · ${t} · from the practice, on EpicDesk`);
  return `${top}${out.join("\n")}${out.length ? "\n" : ""}`;
}

/** one agent's context as a timeline: what she knew, and when. */
export function agentTimeline(home: string, r: Rec): DeskMoment[] {
  const t: DeskMoment[] = [];
  if (r.adopted) t.push({ at: r.adopted, what: "Made from the business file: her voice, her rules and her tools." });
  const docs = (r.built?.docs ?? []).map((d) => `${d.chapter ?? "a chapter"}${typeof d.chars === "number" ? ` (${d.chars.toLocaleString("en")} characters)` : ""}`);
  if (r.built?.at) t.push({ at: r.built.at, what: `Knowledge built from ${docs.length ? docs.join(" and ") : "its chapters"}.` });
  const l = learningsOf(home, r.learnings);
  if (l?.lines) t.push({ at: l.at, what: `${l.lines} learning${l.lines === 1 ? "" : "s"} you approved, in her instructions.` });
  if (r.taken?.at) t.push({ at: r.taken.at, what: `${r.taken.calls ?? 0} call${r.taken.calls === 1 ? "" : "s"} brought back into the Calls chapter.` });
  t.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  t.push({ at: null, what: "Each call: nothing new is added. Her tools read your calendar and inbox live." });
  return t;
}

/** every agent record of one business (docs/agents/<slug>-<kind>.json), with its tools from the last tool test. */
export function wheelAgents(home: string | undefined, slug: string, check: ToolCheck | undefined, c?: Pick<Clinic, "voiceId" | "speed">): DeskAgent[] {
  if (!home) return [];
  const dir = path.join(home, "docs", "agents");
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.startsWith(`${slug}-`) && n.endsWith(".json"));
  } catch {
    return [];
  }
  const order = ["receptionist", "sales", "setup", "boss"];
  return names
    .map((n) => {
      const kind = n.slice(slug.length + 1, -".json".length);
      const r = readJson<Rec>(path.join(dir, n)) ?? {};
      const role = ROLE[kind] ?? { role: kind, does: "" };
      const tested = check?.agents?.find((a) => (r.agentId && a.agentId === r.agentId) || a.agent === r.agent);
      const tools = Object.entries(tested?.tools ?? {}).map(([name, ok]) => ({ name, ok }));
      return {
        id: `${slug}-${kind}`,
        role: role.role,
        name: (r.agent ?? kind).replace(/\s*\([^)]*\)\s*$/, ""),
        does: role.does,
        ...(r.agentId ? { agentId: r.agentId } : {}),
        timeline: agentTimeline(home, r),
        tools,
        ...(tested?.at ?? check?.at ? { testedAt: tested?.at ?? check?.at } : {}),
        ...(kind === "receptionist" ? { voice: { id: c?.voiceId ?? null, speed: c?.speed ?? null }, learnings: readAgentLearnings(home, r.learnings ?? `${slug}-${kind}`) } : {}),
        _o: order.indexOf(kind) < 0 ? 9 : order.indexOf(kind),
      };
    })
    .sort((a, b) => a._o - b._o)
    .map(({ _o, ...a }) => a);
}

/** the desk manager and the EpicDesk partner are ours, one each for the whole account (his Team desk manager). */
export function managerAgent(check: ToolCheck | undefined): DeskAgent {
  const tested = check?.agents?.find((a) => a.agent === "Team desk manager");
  return {
    id: "desk-manager",
    role: "Desk manager",
    name: "Team desk manager",
    does: "The one you talk to. Knows every call and your inbox, treats you as the boss, and can change how the front desk works.",
    timeline: [
      { at: null, what: "Each call: your objectives, their key results and your inbox are read in at its start." },
      { at: null, what: "What you tell it lands in your inbox as a card." },
    ],
    tools: Object.entries(tested?.tools ?? {}).map(([name, ok]) => ({ name, ok })),
    ...(tested?.at ?? check?.at ? { testedAt: tested?.at ?? check?.at } : {}),
  };
}

/** the wheel's key results: the two every front desk has, then each goal the owner gave on a training call. */
export function wheelKeyResults(c: Pick<Clinic, "objectives">, objective: string, week: ClinicWeek | undefined): DeskKeyResult[] {
  const missed = week ? Math.max(0, week.calls - week.answered) : undefined;
  const krs: DeskKeyResult[] = [
    {
      id: "missed-calls",
      objective,
      name: "Missed calls, last 7 days",
      target: "0",
      current: missed === undefined ? null : String(missed),
      light: missed === undefined ? "none" : missed === 0 ? "green" : "red",
      note: week ? `${week.answered} of ${week.calls} call${week.calls === 1 ? "" : "s"} answered.` : "The clinic server did not answer.",
      from: "the calls of the last seven days",
    },
    {
      id: "rating",
      objective,
      name: "Callers' rating, out of 5",
      target: "over 4",
      current: null,
      light: "none",
      note: "Asked by WhatsApp after a call, once her WhatsApp number is live.",
      from: "callers' answers to one WhatsApp question",
    },
  ];
  for (const [i, o] of (c.objectives ?? []).entries())
    krs.push({
      id: `said-${i + 1}`,
      objective,
      name: o.goal,
      target: o.target ?? o.measure ?? "as you said",
      current: null,
      light: "none",
      note: "You said this on a training call. Not measured yet.",
      from: "your training call",
    });
  return krs;
}

export interface ClinicDeskDeps {
  clinics: () => Map<string, Clinic>;
  home: () => string | undefined;
  /** one clinic's last seven days (the briefing's week), here or from the clinic server. */
  week: (slug: string) => Promise<ClinicWeek | undefined>;
  /** one file written, committed and pushed in the home checkout (the clinic server pulls it, and her agent is
   * brought in step on its next call). */
  write?: FileWrite;
  now?: () => number;
}

export function deskView(tenant: string, mine: Clinic[], home: string | undefined, weeks: Map<string, ClinicWeek | undefined>): DeskView {
  const check = readToolCheck(home);
  const wheels = mine.map((c) => {
    const own = (c as Clinic & { objective?: { id?: string; name?: string } }).objective;
    const objective = { id: own?.id ?? DEFAULT_OBJECTIVE.id, name: own?.name ?? DEFAULT_OBJECTIVE.name };
    return {
      slug: c.slug,
      name: c.clinic,
      receptionist: c.receptionist ?? "Your receptionist",
      objective,
      keyResults: wheelKeyResults(c, objective.id, weeks.get(c.slug)),
      agents: [...wheelAgents(home, c.slug, check, c), managerAgent(check)],
    };
  });
  return { tenant, business: wheels[0]?.name ?? "", wheels, recording: RECORDING_RULES };
}

export function mountClinicDesk(api: Hono, d: ClinicDeskDeps) {
  api.get("/tenants/:id/desk", async (c) => {
    const tenant = c.req.param("id") ?? "";
    if (!mayRead(tenant)) return c.json({ error: { code: "not_found", message: "This workspace has no desk." } }, 404);
    // the workspace's wheels: its own business first, then each one whose file's wheelOf names it
    const mine = clinicsOfWorkspace(d.clinics(), tenant);
    if (!mine.length) return c.json(null);
    const weeks = new Map(await Promise.all(mine.map(async (x) => [x.slug, await d.week(x.slug).catch(() => undefined)] as const)));
    c.header("cache-control", "no-store");
    return c.json(deskView(tenant, mine, d.home(), weeks));
  });

  const mineOf = (tenant: string, slug: string) => clinicsOfWorkspace(d.clinics(), tenant).find((x) => x.slug === slug);
  const bad = (message: string) => ({ error: { code: "validation_error", message } });

  // the front desk's voice and pace, picked on the Voice agents chapter: two fields of the business's file
  api.post("/tenants/:id/desk/:slug/voice", async (c) => {
    const tenant = c.req.param("id") ?? "";
    const cl = mayRead(tenant) ? mineOf(tenant, c.req.param("slug") ?? "") : undefined;
    const home = d.home();
    if (!cl || !home || !d.write) return c.json({ error: { code: "not_found", message: "This workspace has no such desk." } }, 404);
    const b = (await c.req.json().catch(() => ({}))) as { voiceId?: unknown; speed?: unknown };
    const voice = typeof b.voiceId === "string" ? DESK_VOICES.find((v) => v.id === b.voiceId) : undefined;
    const speed = typeof b.speed === "number" ? DESK_SPEEDS.find((x) => x.speed === b.speed) : undefined;
    if (b.voiceId !== undefined && !voice) return c.json(bad("Pick one of the voices shown."), 400);
    if (b.speed !== undefined && !speed) return c.json(bad("Pick slower, normal or faster."), 400);
    if (!voice && !speed) return c.json(bad("Nothing to change."), 400);
    const rel = path.join("docs", "clinics", `${cl.slug}.json`);
    const r = await d.write(
      home,
      rel,
      (cur) => {
        const f = JSON.parse(cur ?? "{}") as Record<string, unknown>;
        if (voice) f.voiceId = voice.id;
        if (speed) f.speed = speed.speed;
        return `${JSON.stringify(f, null, 2)}\n`;
      },
      `EpicDesk: ${cl.clinic} picked ${[voice && `the voice ${voice.name}`, speed && `a ${speed.name.toLowerCase()} pace`].filter(Boolean).join(" and ")} for ${cl.receptionist ?? "the front desk"}`,
    );
    if (r.state === "failed") return c.json({ error: { code: "write_failed", message: "It did not save. Try again in a minute." } }, 503);
    return c.json({ ok: true, voiceId: voice?.id ?? cl.voiceId ?? null, speed: speed?.speed ?? cl.speed ?? null });
  });

  // her Learnings chapter as the practice edits it: the whole list, one line each
  api.put("/tenants/:id/desk/:slug/learnings", async (c) => {
    const tenant = c.req.param("id") ?? "";
    const cl = mayRead(tenant) ? mineOf(tenant, c.req.param("slug") ?? "") : undefined;
    const home = d.home();
    if (!cl || !home || !d.write) return c.json({ error: { code: "not_found", message: "This workspace has no such desk." } }, 404);
    const b = (await c.req.json().catch(() => ({}))) as { lines?: unknown };
    if (!Array.isArray(b.lines) || b.lines.length > 60 || !b.lines.every((x) => typeof x === "string")) return c.json(bad("A list of lines, at most 60."), 400);
    const agent = `${cl.slug}-receptionist`;
    const today = new Date(d.now?.() ?? Date.now()).toISOString().slice(0, 10);
    const r = await d.write(
      home,
      path.join("docs", "learnings", "agents", `${agent}.md`),
      (cur) => rewriteLearnings(cur, b.lines as string[], birthText(agent, `${cl.receptionist ?? "Front desk"} · ${cl.clinic} (reception)`, "voice", today), today),
      `EpicDesk: ${cl.clinic} edited ${cl.receptionist ?? "the front desk"}'s learnings (${(b.lines as string[]).length} lines)`,
    );
    if (r.state === "failed") return c.json({ error: { code: "write_failed", message: "It did not save. Try again in a minute." } }, 503);
    return c.json({ ok: true, learnings: readAgentLearnings(home, agent) });
  });
}
