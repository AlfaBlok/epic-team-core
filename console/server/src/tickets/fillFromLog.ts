import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { SpineWrite, SpineWriter } from "../inbox/spineWrite.js";
import { setStateField, stateField } from "../repoState/stateField.js";
import type { WorkLogRow } from "./workLog.js";

/**
 * The last two records a finish fills from its one work log row (the owner's "Yes: fill the last two records from it"
 * on one record of a finish): the epic's state and the objective's where we are.
 *  - epic state: the `Last attempted:` and `Result:` lines of the ticket's spine, Current State, written through the
 *    one spine writer (as the Monitoring line is). A spine whose Last attempted already names this run (its worker
 *    wrote it) is left as it is.
 *  - where we are: one What changed line on the objective's page (scripts/where_we_are.py fill): it keeps the answer
 *    now and the open questions unless the row carries a new answer, and skips a page this run already rewrote.
 * A failed row fills neither: the run did nothing to record. Plain code, no LLM; a fill that fails never fails the report.
 */

type Row = Pick<WorkLogRow, "runId" | "code" | "at" | "outcome" | "done" | "made" | "needsHim" | "failed">;

const flat = (s: string) => s.replace(/\s+/g, " ").trim();
/** the done text without its leading row code, as filledFromLog reads it. */
const doneText = (e: Row) => {
  const d = flat(e.done);
  return d.startsWith(e.code) ? d.slice(e.code.length).replace(/^[:\s]+/, "") : d;
};
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** the two Current State values a finish writes, from its row. */
export function epicStateFromLog(e: Row): { lastAttempted: string; result: string } {
  const made = e.made.length ? ` ; made: ${e.made.slice(0, 3).join(" ")}` : "";
  const needs = e.needsHim ? ` ; needs him: ${short(flat(e.needsHim), 160)}` : "";
  return {
    lastAttempted: `${e.at.slice(0, 16)}Z ${e.code} by its worker (${e.runId}), from its work log row`,
    result: `${e.outcome}: ${short(doneText(e), 500)}${made}${needs}`,
  };
}

/** true when the spine's Last attempted already names this run: its worker wrote the state itself. */
export const stateNamesRun = (text: string, runId: string) => !!stateField(text, "Last attempted")?.value.includes(runId);

export interface EpicStateDeps {
  writer: Pick<SpineWriter, "edit">;
  dir: string;
  path: string;
}

/** the ticket's spine says what its last run did: Last attempted and Result from the row, one commit. */
export async function writeEpicState(d: EpicStateDeps, e: Row): Promise<SpineWrite> {
  if (e.failed || e.outcome === "failed") return { status: "skipped", reason: "a failed row fills no epic state", path: d.path };
  if (!fs.existsSync(path.join(d.dir, d.path))) return { status: "skipped", reason: `${d.path} is not in the checkout`, path: d.path };
  const v = epicStateFromLog(e);
  return d.writer.edit({
    repoDir: d.dir,
    path: d.path,
    label: "Epic state",
    edit: (text) => {
      if (!/^#{1,6}\s+current state\b/im.test(text)) return { skip: `${d.path} has no Current State` };
      if (stateNamesRun(text, e.runId)) return { text, msg: "", body: "" }; // its worker wrote it: nothing to fill
      const next = setStateField(setStateField(text, "Last attempted", v.lastAttempted, ["Phase", "Status"]), "Result", v.result, ["Last attempted"]);
      return {
        text: next,
        msg: `${e.code} epic state filled from its work log row`,
        body: `The run ${e.runId} ended with its work log row; the console wrote Last attempted and Result of ${d.path} from it (one record of a finish).`,
      };
    },
  });
}

export type WhereFill = { ok: boolean; skipped?: string; objective?: string; commit?: string; reason?: string };

/** the objective's where we are gets the run's What changed line: scripts/where_we_are.py fill in the home checkout. */
export function fillWhereWeAre(o: { home: string | undefined; checkout?: string; objective?: string; root?: string; noCommit?: boolean; python?: string; timeoutMs?: number }, e: Row & { answer?: string }): Promise<WhereFill> {
  return new Promise((ok) => {
    if (e.failed || e.outcome === "failed") return ok({ ok: true, skipped: "a failed row fills no where we are" });
    const script = o.home ? path.join(o.home, "scripts", "where_we_are.py") : "";
    if (!o.home || !fs.existsSync(script)) return ok({ ok: false, reason: "where_we_are.py is not on this console" });
    const args = [script, ...(o.root ? ["--root", o.root] : []), "fill", "--row", e.code, "--by", e.runId, "--changed", short(doneText(e), 400), "--json"];
    if (e.answer?.trim()) args.push("--answer", e.answer.trim());
    if (o.checkout) args.push("--repo", o.checkout);
    if (o.objective) args.push("--objective", o.objective);
    if (o.noCommit) args.push("--no-commit");
    execFile(o.python ?? "python3", args, { cwd: o.home, timeout: o.timeoutMs ?? 120_000, maxBuffer: 1 << 20, encoding: "utf8" }, (err, out, errOut) => {
      const line = String(out ?? "").trim().split("\n").pop() ?? "";
      try {
        return ok(JSON.parse(line) as WhereFill);
      } catch {
        return ok({ ok: false, reason: String(errOut || err?.message || line).trim().slice(-300) });
      }
    });
  });
}
