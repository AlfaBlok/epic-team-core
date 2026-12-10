import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { homeRepo, ownerName } from "../identity.js";
import { objectiveOfRow, readObjectiveIndex } from "./ticketContext.js";

/**
 * Context built by code (the blueprint's build order, step 3: "What a waking mind reads"). Every agent the console
 * starts reads the same layers, in this order, and no hand-typed brief comes first:
 *   his question, in his words  (the summit: "The top of the mountain is small")
 *   company rules               (short, the same for every agent: "how things work here")
 *   the department              (the row's objective index: the chapters' summaries, each with where the full chapter is)
 *   the ticket                  (its context to read first, his newest words, then the manager's brief as detail)
 * The message opens with a stamp line naming the role, row and objective, so a start path (and the session hook) can
 * tell a message code built from one a person typed. The owner: "Imagine that this is a company and you arrive on
 * day one and they train you on how things work here."
 */
export const BUILT_BY_CODE = "Context built by code";
export const QUESTION_HEAD = "The question, in his words";
export const COMPANY_HEAD = "Company rules";
export const DEPARTMENT_HEAD = "The department";
export const TICKET_HEAD = "The ticket";

const ROW = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/;
const CODE = /\b[A-Z][A-Za-z0-9]*-[A-Z]?\d+[a-z]?\b/;

/** the rules every agent reads, whatever its role: short. A role's own rules come after, read only by that role. */
export const companyRules = (): string[] => [
  `1. ${ownerName()}'s newest word wins. Quote his words, never swap them for your own reading; a point of his you do not deliver is said, never dropped.`,
  "2. The repo is the only source: decisions and state go into the spine and the objective's chapters, never only into a database or a chat.",
  "3. Read the department below before you plan; open a full chapter only when your step needs it, and write back to it when you finish.",
  `4. Never build what he did not ask for. Truly unsure what he meant? One plain question on his inbox, and carry on with what is clear.`,
  "5. Finish the job in this turn, and show it: the answer in one line, then a picture, prose last.",
];

/** the home repo's checkout beside a row's checkout (or the checkout itself when it is the home repo). */
const homeOf = (repoDir: string): string => {
  const base = path.basename(repoDir).replace(/-[A-Z][A-Za-z0-9]*-[A-Z]?\d+[a-z]?(-w[0-9a-f]+)?$/, "");
  return base === homeRepo() ? repoDir : path.join(path.dirname(repoDir), homeRepo());
};

type SpineRow = { cells: Record<string, string> };

/** a row's line in any spine of the checkout, its cells by the table's header (undefined when no spine holds it). */
export function spineRow(repoDir: string, row: string): SpineRow | undefined {
  if (!ROW.test(row)) return undefined;
  let files: string[];
  try {
    files = fs.readdirSync(path.join(repoDir, "docs/spines")).filter((f) => f.endsWith(".md"));
  } catch {
    return undefined;
  }
  const split = (l: string) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
  for (const f of files) {
    let text: string;
    try {
      text = fs.readFileSync(path.join(repoDir, "docs/spines", f), "utf8");
    } catch {
      continue;
    }
    if (!text.includes(`| ${row} |`)) continue;
    let header: string[] = [];
    for (const l of text.split("\n")) {
      if (!l.startsWith("|")) continue;
      const cells = split(l);
      if (cells.includes("Status") && cells.includes("Depends On")) header = cells;
      else if (cells[0] === row && header.length) return { cells: Object.fromEntries(header.map((h, i) => [h, cells[i] ?? ""])) };
    }
  }
  return undefined;
}

/** the row a follow-up hangs under: the first row code in its Depends On cell. */
const parentOf = (repoDir: string, row: string): string | undefined => spineRow(repoDir, row)?.cells["Depends On"]?.match(CODE)?.[0];

/**
 * the objective a row is on: the index map's answer, else its parent's (a follow-up his press started is newer than
 * the map, and its worker started with no department at all), up to three rows up.
 */
export function objectiveOfRowOrParent(repoDir: string | undefined, row: string): string | undefined {
  if (!repoDir) return undefined;
  const home = homeOf(repoDir), repo = path.basename(repoDir);
  let at: string | undefined = row;
  for (let up = 0; at && up < 4; up++) {
    const got = objectiveOfRow(home, repo, at);
    if (got) return got;
    at = parentOf(repoDir, at);
  }
  return undefined;
}

/** a card's one front-matter field, unquoted. */
const cardField = (text: string, key: string): string | undefined => {
  const m = text.match(new RegExp(`^${key}:\\s*(.+)$`, "m"));
  return m ? m[1].trim().replace(/^'(.*)'$/s, "$1").replace(/^"(.*)"$/s, "$1").replace(/''/g, "'") : undefined;
};

/** his question for this row: the brief's own quote of him, else the card the row follows (his words and what it asked him). */
export function questionOf(repoDir: string | undefined, row: string, brief: string): string {
  const quoted = brief.match(/His words: "([\s\S]+?)"(?:\n|$)/)?.[1];
  if (quoted) return `"${quoted.trim()}"`;
  if (!repoDir) return "";
  for (const r of [row, parentOf(repoDir, row)]) {
    if (!r) continue;
    let text: string;
    try {
      text = fs.readFileSync(path.join(repoDir, "docs/cards", `${r}.md`), "utf8");
    } catch {
      continue;
    }
    const source = cardField(text, "source"), decision = cardField(text, "decision");
    if (source || decision)
      return [source && `Where it came from: ${source}`, decision && r !== row && `The card he pressed to start this row asked: ${decision}`].filter(Boolean).join("\n");
  }
  const title = spineRow(repoDir, row)?.cells["Title"];
  return title ? `No words of his are kept on this row yet. Its title: ${title}` : "";
}

/** the department layer: the objective's index, whole (its chapters' summaries with where each full chapter is). */
export function departmentOf(repoDir: string | undefined, row: string): { objective?: string; text: string } {
  const objective = objectiveOfRowOrParent(repoDir, row);
  const index = repoDir && objective ? readObjectiveIndex(homeOf(repoDir), objective) : undefined;
  if (index) return { objective, text: index };
  return {
    objective,
    text: objective
      ? `The objective ${objective} has no index yet: build it with \`python3 ~/github/${homeRepo()}/scripts/objective_index.py build ${objective}\` and read it before you plan.\n`
      : `No objective is known for ${row}: say so in your run summary, and read its epic's Current State instead.\n`,
  };
}

/** the stamp line: role, row, objective, and a short hash of the layers it opens. */
const stampOf = (role: string, row: string, objective: string, body: string): string =>
  `${BUILT_BY_CODE}: role ${role}, row ${row}, objective ${objective}, layers question, company, department, ticket (${createHash("sha256").update(body).digest("hex").slice(0, 12)}).`;

/** the stamp a message opens with, read back; undefined for a message no code built. */
export function builtByCode(message: string): { role: string; row: string; objective: string } | undefined {
  const m = message.match(new RegExp(`^${BUILT_BY_CODE}: role (\\S+), row (\\S+), objective (\\S+), layers`));
  return m ? { role: m[1], row: m[2], objective: m[3] } : undefined;
}

/**
 * the whole opening of an agent's first message, built by code. `lead` opens it right under the stamp (the deck line);
 * `ticket` is the ticket layer's parts in order (context to read first, his newest words, the manager's brief); the department may be given (a test, a caller that read
 * it) or is read from the row's objective.
 */
export function buildAgentContext(o: { role: string; row: string; repoDir?: string; brief: string; department?: { objective?: string; text: string }; ticket: string[]; lead?: string[] }): string {
  const question = questionOf(o.repoDir, o.row, o.brief);
  const dept = o.department ?? departmentOf(o.repoDir, o.row);
  const body = [
    // what opens every message of its goal, right under the stamp (the milestone's deck)
    ...(o.lead?.length ? [...o.lead, ""] : []),
    `## ${QUESTION_HEAD}`,
    question || `No words of his are kept for ${o.row}: read its row and notes below.`,
    "",
    `## ${COMPANY_HEAD}`,
    ...companyRules(),
    "",
    `## ${DEPARTMENT_HEAD}${dept.objective ? `: ${dept.objective}` : ""}`,
    dept.text.trim(),
    "",
    `## ${TICKET_HEAD}: ${o.row}`,
    ...o.ticket.filter(Boolean),
  ].join("\n");
  return `${stampOf(o.role, o.row, dept.objective ?? "none", body)}\n\n${body}`;
}


/** the start gate: an agent starts only on a message code built. A text no code built is refused, never launched. */
export function refuseUnbuilt(message: string, role: string): void {
  const got = builtByCode(message);
  if (!got || got.role !== role) throw new Error(`refused: a ${role} starts only on context built by code (its message has no "${BUILT_BY_CODE}" stamp)`);
}
