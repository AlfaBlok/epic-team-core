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

/** the check under a learning (scripts/learnings.py writes it, its verify records the state on a flip). */
export interface LearningCheck {
  kind: "test" | "number" | "rule" | "bad";
  cmd: string;
  /** `<= 0`, for a number */
  expect?: string;
  state: "passing" | "failing" | "not run";
  since?: string;
}
/** what happened before the learning, or after it: a date, one plain line, a link. */
export interface LearningSeen {
  at: string;
  what: string;
  link?: string;
}
export interface Learning {
  at: string;
  text: string;
  from: string;
  check?: LearningCheck;
  before?: LearningSeen;
  after?: LearningSeen;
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
// the proof under a line (scripts/learnings.py SUB, CHECK, SEEN: the same shapes)
const SUB = /^\s+- (check|before|after):\s*(.+?)\s*$/;
const CHECK = /^(test|number|rule) · `([^`]+)`(?: · expect (==|<=|>=|<|>) (-?\d+(?:\.\d+)?))?(?: · (passing|failing) since (\S+))?$/;
const SEEN = /^(\d{4}-\d{2}-\d{2}(?:T[\d:]+Z)?) · (.+?)(?: · (\S+))?$/;

export function parseCheck(t: string): LearningCheck {
  const m = CHECK.exec(t);
  if (!m) return { kind: "bad", cmd: t, state: "failing" };
  return { kind: m[1] as LearningCheck["kind"], cmd: m[2], ...(m[3] ? { expect: `${m[3]} ${m[4]}` } : {}), state: (m[5] as LearningCheck["state"]) ?? "not run", ...(m[6] ? { since: m[6] } : {}) };
}

export function parseSeen(t: string): LearningSeen {
  const m = SEEN.exec(t);
  return m ? { at: m[1], what: m[2].trim(), ...(m[3] ? { link: m[3] } : {}) } : { at: "", what: t };
}

/** proven: a passing check, and a before and an after (the same rule as learnings.py proven). */
export const isProven = (l: Learning) => l.check?.state === "passing" && !!l.before && !!l.after;

export function parseLearnings(text: string): Learning[] {
  const out: Learning[] = [];
  for (const l of text.replace(/\r\n/g, "\n").split("\n")) {
    const m = LINE.exec(l);
    if (m) {
      out.push({ at: m[1], text: m[2].trim(), from: (m[3] ?? "").trim() });
      continue;
    }
    const s = SUB.exec(l);
    const last = out[out.length - 1];
    if (s && last) {
      if (s[1] === "check") last.check = parseCheck(s[2]);
      else last[s[1] as "before" | "after"] = parseSeen(s[2]);
    }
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

/** the root spine's Operating Learnings, one more chapter (`root`), read where they live, with the proof
 * learnings.py writes under each line (scripts/learnings.py ROOT_LINE: the same shape). */
const ROOT_LINE = /^- (?:\*\*)?(L-\d+) \(([^)]*)\)[^:\n]*:\s*(.*)$/;
export const ROOT_FILE = "docs/spines/root.md";
export function parseRootLearnings(text: string): Learning[] {
  const ls = text.replace(/\r\n/g, "\n").split("\n");
  const a = ls.findIndex((l) => l.trim() === "## Operating Learnings");
  if (a < 0) return [];
  const out: Learning[] = [];
  for (let i = a + 1; i < ls.length && !ls[i].startsWith("## "); i++) {
    const m = ROOT_LINE.exec(ls[i]);
    if (m) {
      out.push({ at: /\d{4}-\d{2}-\d{2}/.exec(m[2])?.[0] ?? "", text: `${m[1]}: ${m[3].trim()}`, from: "root spine" });
      continue;
    }
    const s = SUB.exec(ls[i]);
    const last = out[out.length - 1];
    if (s && last) {
      if (s[1] === "check") last.check = parseCheck(s[2]);
      else last[s[1] as "before" | "after"] = parseSeen(s[2]);
    }
  }
  return out;
}
export function readRootLearnings(dir = learningsDir()): AgentLearnings | undefined {
  if (!dir) return undefined;
  try {
    const text = fs.readFileSync(path.join(dir, "..", "..", "spines", "root.md"), "utf8");
    return { agent: "root", file: ROOT_FILE, born: true, lines: parseRootLearnings(text) };
  } catch {
    return undefined;
  }
}

/**
 * An objective's or a campaign's own Learnings chapter. The owner: "where are learnings, man?", and "Show the epic
 * learnings on the Learnings tab". What the objective learned lives where it is already written and read, never copied:
 * the Operating Learnings of each spine that runs it (its epics, its campaign Plan; a campaign's own spine) and its
 * written Learnings chapter (docs/objective-index/<id>/learnings.md, the summary every wake and brief of that objective
 * reads first). Both line shapes are read: `- L-<n> (<date>) ...: <rule>` and
 * `- L-<n> | applies when | rule | why | confirmed <date>`, each with its check, before and after under it.
 */
const PIPE_LINE = /^- (?:\*\*)?(L-\d+)(?:\*\*)?\s*\|\s*([^|]*)\|\s*([^|]*)(?:\|\s*([^|]*))?(?:\|\s*(.*))?$/;
const DATE = /\d{4}-\d{2}-\d{2}/;
export function parseSpineLearnings(text: string, from: string): Learning[] {
  const ls = text.replace(/\r\n/g, "\n").split("\n");
  const a = ls.findIndex((l) => l.trim() === "## Operating Learnings");
  if (a < 0) return [];
  const out: Learning[] = [];
  for (let i = a + 1; i < ls.length && !ls[i].startsWith("## "); i++) {
    const p = PIPE_LINE.exec(ls[i]);
    const r = p ? undefined : ROOT_LINE.exec(ls[i]);
    if (p) {
      const when = p[2].trim();
      out.push({ at: DATE.exec(p[5] ?? "")?.[0] ?? DATE.exec(ls[i])?.[0] ?? "", text: `${p[1]}: ${when ? `when ${when}, ` : ""}${p[3].trim()}`, from });
      continue;
    }
    if (r) {
      out.push({ at: DATE.exec(r[2])?.[0] ?? "", text: `${r[1]}: ${r[3].trim()}`, from });
      continue;
    }
    const s = SUB.exec(ls[i]);
    const last = out[out.length - 1];
    if (s && last) {
      if (s[1] === "check") last.check = parseCheck(s[2]);
      else last[s[1] as "before" | "after"] = parseSeen(s[2]);
    }
  }
  return out;
}

/** the written chapter summary (objective_index.py summary): a `Rewritten <date> by <run> for <row>` head, `- ` lines. */
export function parseChapterSummary(text: string): Learning[] {
  const head = /Rewritten (\d{4}-\d{2}-\d{2})\S* by \S+(?: for (\S+))?/.exec(text);
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((l) => l.startsWith("- "))
    .map((l) => ({ at: head?.[1] ?? "", text: l.slice(2).trim(), from: head?.[2] ? `its Learnings chapter, ${head[2]}` : "its Learnings chapter" }));
}

/** one spine or chapter file the own chapter reads: where it lives (repo and path) and its absolute path on this host. */
export interface OwnSource {
  repo: string;
  file: string;
  abs?: string;
  kind: "spine" | "summary";
}
/** the objective's (or campaign's) own chapter as one Learnings entry, first on its tab; undefined when it has no source. */
export function ownLearnings(name: string, sources: OwnSource[]): (AgentLearnings & { name: string; kind: "own"; onWheel: true }) | undefined {
  if (!sources.length) return undefined;
  const lines: Learning[] = [];
  const seen = new Set<string>();
  for (const s of sources) {
    if (!s.abs || seen.has(s.abs)) continue;
    seen.add(s.abs);
    let text = "";
    try {
      text = fs.readFileSync(s.abs, "utf8");
    } catch {
      continue;
    }
    lines.push(...(s.kind === "summary" ? parseChapterSummary(text) : parseSpineLearnings(text, `${s.repo} ${s.file}`)));
  }
  const files = sources.map((s) => `${s.repo} ${s.file}`);
  return { agent: "own", name, kind: "own", onWheel: true, born: lines.length > 0, file: files.join(" · "), lines: [...lines].reverse() };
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
  const reads = kind === "voice" ? "every build of this voice agent (its instructions, the system prompt ElevenLabs holds; no knowledge base)" : "every wake of this persona (its wake prompt)";
  return [
    `# Learnings: ${name}`,
    "",
    `Agent: \`${agent}\` · ${kind} · born ${at.slice(0, 10)}. Read at ${reads}. One line each, newest last:`,
    "`- <date> · <the learning, one plain line> · from <where it came from: a row, a call, his words>`.",
    `Write with \`python3 scripts/learnings.py add ${agent} "<learning>" --from <source>\`.`,
    "Each line carries its check and its before and after under it (`learnings.py prove`).",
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
    `- When this wake teaches you something that should change how you work next time (his correction, a mistake you will not repeat), add it before you finish, with its check (a test, a measured number or a gate's rule) and what happened before: \`python3 ~/github/${home}/scripts/learnings.py add ${l.agent} "<one plain line>" --from <row or run> --check-kind test|number|rule --check "<command>" [--expect "<= 0"] --before "<date> · what happened · <link>"\`; once you see it work, add the after: \`learnings.py prove ${l.agent} <n> --after "<date> · what happens now · <link>"\`. Name it in your report as \`learned: <line>\`.`,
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

/** the Learnings tab of one wheel: its own chapter (ownLearnings), then the chapters of the agents on it (its personas, its voice agents whose record
 * names this objective), then every other agent's, each with its lines newest first. */
export function wheelLearnings(wheel: string, onWheel: { agent: string; name: string; kind: "persona" | "voice" }[], dir = learningsDir(), own?: ReturnType<typeof ownLearnings>) {
  const all = listLearnings(dir);
  const seen = new Set<string>();
  const mine = onWheel.map((a) => {
    seen.add(a.agent);
    const l = all.find((x) => x.agent === a.agent) ?? readLearnings(a.agent, dir);
    return { ...l, name: a.name, kind: a.kind, onWheel: true, lines: [...l.lines].reverse() };
  });
  const root = readRootLearnings(dir);
  const rootRow = root && root.lines.length ? [{ ...root, name: "Root spine: every agent", kind: "persona" as const, onWheel: false, lines: [...root.lines].reverse() }] : [];
  const rest = all.filter((l) => !seen.has(l.agent)).map((l) => ({ ...l, name: l.agent, kind: (/-(receptionist|boss|ours|sales|setup)$/.test(l.agent) ? "voice" : "persona") as "persona" | "voice", onWheel: false, lines: [...l.lines].reverse() }));
  // the objective's (or campaign's) own chapter first: what it learned, then what each agent on it learned
  const agents = [...(own ? [own] : []), ...mine, ...rest, ...rootRow];
  const every = agents.flatMap((a) => a.lines);
  return {
    wheel,
    dir: LEARNINGS_DIR,
    agents,
    born: agents.filter((a) => a.born).length,
    lines: every.length,
    // how many carry a passing check, and a before and after too (the Kernel's measure reads the same lines)
    passing: every.filter((l) => l.check?.state === "passing").length,
    proven: every.filter(isProven).length,
  };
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
