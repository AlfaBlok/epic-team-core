import fs from "node:fs";
import path from "node:path";
import { homeRepo } from "../identity.js";
import { newestWordsSection, readHisWords } from "../desk/hisObjectives.js";

/**
 * Context to read first: the desk's new-or-existing lookup, kept on the ticket when it is filed (the home repo's
 * scripts/ticket_context.py writes docs/context/<row>.md in the row's repo: the top hits with a score and a link each).
 * Every worker brief opens with it. The owner: "when we create a ticket ... why shouldn't we include in the ticket
 * itself, Hey, make sure that you understand this context before attacking the problem".
 */
export const CONTEXT_HEAD = "Context to read first";
export const contextRel = (row: string) => `docs/context/${row}.md`;
const ROW = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/;

/** the brief's opening section from a sidecar's text: its numbered list under one heading (mirrors section() in the script). */
export function contextSection(text: string, rel: string): string {
  const lines = text.split("\n");
  const list = lines.filter((l) => /^(\d+\.|- )/.test(l));
  const built = (lines.find((l) => l.startsWith("Built ")) ?? "").split(" by ")[0];
  return [`## ${CONTEXT_HEAD} (${rel})`, `${built || "Kept"} when the ticket was filed. Read each before you plan.`, ...list].join("\n") + "\n";
}

/** how a brief gets the section when the row has none yet: the script builds it, writes it and commits it. */
export const contextMissing = (row: string, repo?: string): string =>
  `## ${CONTEXT_HEAD} (${contextRel(row)})\nNone kept for ${row} yet: run \`python3 ~/github/${homeRepo()}/scripts/ticket_context.py brief ${row} --repo ~/github/${repo || homeRepo()}\` ` +
  "(it builds the lookup, writes and commits the file) and open the brief with what it prints.\n";

/** the section for one row of a checkout, or undefined when the row has no sidecar (or the row id is not one). */
export function readTicketContext(repoDir: string | undefined, row: string): string | undefined {
  if (!repoDir || !ROW.test(row)) return undefined;
  try {
    return contextSection(fs.readFileSync(path.join(repoDir, contextRel(row)), "utf8"), contextRel(row));
  } catch {
    return undefined;
  }
}

/**
 * his newest words on the objectives a worker brief names: read from the home repo's his words file beside the
 * row's checkout; "" when none is named or the file is missing.
 */
export function briefNewestWords(repoDir: string | undefined, brief: string): string {
  if (!repoDir) return "";
  return newestWordsSection(readHisWords(path.dirname(repoDir), homeRepo()), brief);
}

/**
 * Each objective's index (requirement R0, part wake-reading): a tiny summary per chapter, linked not copied, built and
 * kept fresh by the home repo's scripts/objective_index.py into docs/objective-index/<objective id>.md. Every wake and
 * every brief of THAT objective opens with it, and no other objective's. Why: a worker offered places the owner had
 * already ruled out, while his criteria and those rulings sat unread in the objective's own repo.
 */
export const OBJECTIVE_INDEX_HEAD = "What we already know";
const INDEX_DIR = "docs/objective-index";
const OID = /^[\w-]{1,80}$/;
type IndexMap = { rows?: Record<string, string>; prefixes?: Record<string, string>; repos?: Record<string, string>; aliases?: Record<string, string> };
let mapCache: { file: string; mtime: number; map: IndexMap } | undefined;

function readIndexMap(homeDir: string): IndexMap {
  const file = path.join(homeDir, INDEX_DIR, "map.json");
  try {
    const mtime = fs.statSync(file).mtimeMs;
    if (mapCache?.file === file && mapCache.mtime === mtime) return mapCache.map;
    const map = JSON.parse(fs.readFileSync(file, "utf8")) as IndexMap;
    mapCache = { file, mtime, map };
    return map;
  } catch {
    return {};
  }
}

/** the repo's key in the map: a worker worktree <repo>-<row> and a GitHub name (the map's aliases) both fold to the checkout name. */
export const indexRepoKey = (repo: string, aliases: Record<string, string> = {}): string => {
  const name = (repo.split("/").pop() || repo).replace(/-[A-Z][A-Za-z0-9]*-[A-Z]?\d+[a-z]?$/, "");
  return aliases[name] ?? name;
};

/** the objective a row is on, as the index map says: its row, else its row code's prefix, else a repo that holds one objective. */
export function objectiveOfRow(homeDir: string | undefined, repo: string | undefined, row: string): string | undefined {
  if (!homeDir || !repo || !ROW.test(row)) return undefined;
  const m = readIndexMap(homeDir), key = indexRepoKey(repo, m.aliases);
  return m.rows?.[`${key}:${row}`] ?? m.prefixes?.[`${key}:${row.split("-")[0]}`] ?? m.repos?.[key];
}

/** an objective's index, whole; undefined when it has none yet. */
export function readObjectiveIndex(homeDir: string | undefined, objective: string | undefined): string | undefined {
  if (!homeDir || !objective || !OID.test(objective)) return undefined;
  try {
    return fs.readFileSync(path.join(homeDir, INDEX_DIR, `${objective}.md`), "utf8").trim() + "\n";
  } catch {
    return undefined;
  }
}

/** the index a worker brief opens with: the row's own objective's, read from the home repo beside the row's checkout. */
export function briefObjectiveIndex(repoDir: string | undefined, row: string): string | undefined {
  if (!repoDir) return undefined;
  const home = path.join(path.dirname(repoDir), homeRepo());
  return readObjectiveIndex(home, objectiveOfRow(home, path.basename(repoDir), row));
}
