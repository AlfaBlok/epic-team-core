import fs from "node:fs";
import path from "node:path";
import { hostReposRoot, homeRepo } from "./identity.js";
import { resolveRepo } from "./adapters/repos.js";

/**
 * Learnings: a chapter every agent is born with.
 *
 * The owner, voice note e-25438b (3 Dec 04:47Z): "When we say that something can learn, it's like, look, we have this
 * evidence ... Before and after, and then the thing has learned." The engine blueprint found the weak link: "the wake
 * prompt never names the learnings, so a mind gets them only if it binds its spine". Now every agent, a persona or a
 * voice agent (the clinic receptionist too), has one file from birth,
 *
 *   <home repo>/docs/learnings/agents/<agent>.md   `- <date> · <the learning> · from <where it came from>` lines
 *
 * written by `python3 scripts/learnings.py add <agent> "<learning>" --from <source>`, read by every wake prompt
 * (wakePrompt.ts learningsSection) and every voice agent build (voiceAgentMaker.ts, scripts/voice_agent.py), shown on
 * every product's Learnings tab (docs/totems/<product>.json wheel.tabs, GET /api/learnings). A missing file is an empty
 * chapter at the same place, never a missing one: the section is in the prompt from the first wake.
 */
export const LEARNINGS_DIR = "docs/learnings/agents";
/** the newest lines a prompt carries (the prompt is cut where it is heaviest; the chapter stays small). */
export const PROMPT_LINES = 12;

export const agentSlug = (name: string) =>
  name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "agent";

/** a persona's agent name: its name's slug in the home world, `<world>-<slug>` in another world (each world's
 * Delivery Manager is its own agent, with its own chapter). */
export const personaAgent = (name: string, world?: string, home?: string) =>
  !world || world === home ? agentSlug(name) : `${agentSlug(world)}-${agentSlug(name)}`;

/** a voice agent made by the console for a clinic: `<slug>-receptionist`, else `<slug>-<role>` (the record's name). */
export const voiceAgentSlug = (clinic: string, role: string) => `${clinic}-${role === "reception" ? "receptionist" : role}`;

export interface Learning {
  at: string;
  text: string;
  from: string;
}
export interface AgentLearnings {
  agent: string;
  /** repo-relative path of the chapter's file */
  file: string;
  /** the file exists (born); false reads as an empty chapter at the same place */
  born: boolean;
  /** oldest first, as written */
  lines: Learning[];
}

/** the app's own home checkout (the same one the totems read), set once at start; unset: the host's repos root. */
let homeOf: (() => string | undefined) | undefined;
export const useLearningsHome = (f: () => string | undefined) => void (homeOf = f);

/** the home repo's learnings directory: CONSOLE_LEARNINGS_DIR (tests), else <home checkout>/docs/learnings/agents. */
export function learningsDir(): string | undefined {
  if (process.env.CONSOLE_LEARNINGS_DIR) return process.env.CONSOLE_LEARNINGS_DIR;
  const home = homeOf?.() ?? resolveRepo(hostReposRoot(), homeRepo())?.path;
  return home ? path.join(home, LEARNINGS_DIR) : undefined;
}

const LINE = /^- (\d{4}-\d{2}-\d{2}(?:T[\d:]+Z)?)\s*·\s*(.+?)(?:\s*·\s*from\s+(.+))?\s*$/;

export function parseLearnings(text: string): Learning[] {
  const out: Learning[] = [];
  for (const l of text.replace(/\r\n/g, "\n").split("\n")) {
    const m = LINE.exec(l);
    if (m) out.push({ at: m[1], text: m[2].trim(), from: (m[3] ?? "").trim() });
  }
  return out;
}

export function readLearnings(agent: string, dir = learningsDir()): AgentLearnings {
  const file = `${LEARNINGS_DIR}/${agent}.md`;
  if (!dir) return { agent, file, born: false, lines: [] };
  try {
    return { agent, file, born: true, lines: parseLearnings(fs.readFileSync(path.join(dir, `${agent}.md`), "utf8")) };
  } catch {
    return { agent, file, born: false, lines: [] };
  }
}

/** every agent's chapter in the directory (for the Learnings tab). */
export function listLearnings(dir = learningsDir()): AgentLearnings[] {
  if (!dir || !fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((f) => readLearnings(f.slice(0, -3), dir));
}

/** the file a new agent is born with (scripts/learnings.py writes the same header). */
export function birthText(agent: string, name: string, kind: "persona" | "voice", at: string): string {
  const reads = kind === "voice" ? "every build of this voice agent (its instructions and its knowledge base)" : "every wake of this persona (its wake prompt)";
  return [
    `# Learnings: ${name}`,
    "",
    `Agent: \`${agent}\` · ${kind} · born ${at.slice(0, 10)}. Read at ${reads}. One line each, newest last:`,
    "`- <date> · <the learning, one plain line> · from <where it came from: a row, a call, his words>`.",
    `Write with \`python3 scripts/learnings.py add ${agent} "<learning>" --from <source>\`.`,
    "",
    "## Learnings",
    "",
  ].join("\n");
}

/** the wake prompt's chapter: always there, from the first wake; the newest lines, how to add one, where it lives. */
export function learningsSection(l: AgentLearnings, home = homeRepo()): string {
  const newest = l.lines.slice(-PROMPT_LINES);
  return [
    "## Your Learnings (a chapter you were born with)",
    `- Yours: \`${l.file}\` in ${home}${l.born ? "" : " (none written yet)"}. Follow each line below on this wake; a newer one overrides an older one.`,
    ...(newest.length ? newest.map((x) => `- ${x.at} · ${x.text}${x.from ? ` (from ${x.from})` : ""}`) : ["- None yet."]),
    ...(l.lines.length > newest.length ? [`- (${l.lines.length - newest.length} older in the file.)`] : []),
    `- When this wake teaches you something that should change how you work next time (his correction, a mistake you will not repeat), add it before you finish: \`python3 ~/github/${home}/scripts/learnings.py add ${l.agent} "<one plain line>" --from <row or run>\`. Name it in your report as \`learned: <line>\`.`,
  ].join("\n");
}

/** a voice agent's lines: what it learned from earlier calls, followed on every call (its instructions). */
export function voiceLearningLines(l: AgentLearnings, lang?: string): string[] {
  const newest = l.lines.slice(-PROMPT_LINES);
  if (!newest.length) return [];
  return [
    "",
    lang === "en" ? "# What you learned (your Learnings, follow it on every call)" : "# Lo que has aprendido (tus Learnings, síguelo en cada llamada)",
    ...newest.map((x) => `- ${x.text}`),
  ];
}

/** the Learnings tab of one wheel: the chapters of the agents on it first (its personas, its voice agents whose record
 * names this objective), then every other agent's, each with its lines newest first. */
export function wheelLearnings(wheel: string, onWheel: { agent: string; name: string; kind: "persona" | "voice" }[], dir = learningsDir()) {
  const all = listLearnings(dir);
  const seen = new Set<string>();
  const mine = onWheel.map((a) => {
    seen.add(a.agent);
    const l = all.find((x) => x.agent === a.agent) ?? readLearnings(a.agent, dir);
    return { ...l, name: a.name, kind: a.kind, onWheel: true, lines: [...l.lines].reverse() };
  });
  const rest = all.filter((l) => !seen.has(l.agent)).map((l) => ({ ...l, name: l.agent, kind: (/-(receptionist|boss|ours|sales|setup)$/.test(l.agent) ? "voice" : "persona") as "persona" | "voice", onWheel: false, lines: [...l.lines].reverse() }));
  const agents = [...mine, ...rest];
  return { wheel, dir: LEARNINGS_DIR, agents, born: agents.filter((a) => a.born).length, lines: agents.reduce((n, a) => n + a.lines.length, 0) };
}

/** the voice agents whose record (docs/agents/<agent>.json) names this objective. */
export function voiceAgentsOn(wheel: string, home: string | undefined): { agent: string; name: string; kind: "voice" }[] {
  if (!home) return [];
  const d = path.join(home, "docs/agents");
  try {
    return fs
      .readdirSync(d)
      .filter((f) => f.endsWith(".json"))
      .flatMap((f) => {
        try {
          const r = JSON.parse(fs.readFileSync(path.join(d, f), "utf8")) as { objective?: string; agent?: string; learnings?: string };
          // a record of a console-made agent names that agent's chapter (`learnings`): one agent, one chapter
          return r.objective === wheel ? [{ agent: r.learnings || f.slice(0, -5), name: r.agent ?? f.slice(0, -5), kind: "voice" as const }] : [];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
}
