import { parentPort } from "node:worker_threads";
import { setIdentity, type Identity } from "../identity.js";
import { trackDeps } from "./fileDeps.js";
import { buildTree } from "./tree.js";
import type { MilestoneRef } from "./milestone.js";
import type { SpinesJson } from "./spines.js";
import type { OwnerInfo } from "../tenancy/owner.js";
import { scanPlan, type ScanPlan } from "../inbox/refsScan.js";
import fs from "node:fs";
import { matchFile, type FileMatch } from "../desk/requests.js";
import { runOffJob } from "./offJobs.js";
// the core's named off jobs (the hosted worker entry imports its own beside this)
import "../scorecardsOff.js";

/**
 * the tree worker's message loop (treeWorker.ts loads it). One job: build one milestone tree with its file
 * deps (the same `trackDeps(() => buildTree(...))` the main thread ran) and post both back. spines.py outputs are kept
 * by id (`sid`) so one output is cloned across once, not on every build; an id this side no longer holds is asked for
 * again (`need`).
 */
export interface TreeJob {
  id: number;
  reposRoot: string;
  m: MilestoneRef & { title?: string };
  owner: OwnerInfo;
  /** the main thread's identity now (its owner can change at run time: a tenant row) */
  identity?: Partial<Identity>;
  sid?: number;
  spines?: SpinesJson;
}
/** read a milestone's spine files for its `waits on` references (inbox/refs.ts scanTreeOff). */
export interface ScanJob {
  id: number;
  scan: { plan: ScanPlan; repoDir: string; repoName: string };
}
/** read one epic file and match it to his recent words and request ids (desk/requests.ts createRequestRows). */
export interface MatchJob {
  id: number;
  match: { file: string; repo: string; rel: string; wantedKey: string; bySh?: Map<string, Set<string>> };
}
/** a named job of adapters/offJobs.ts. */
export interface RunJob {
  id: number;
  run: { kind: string; args: unknown };
}
export type TreeReply = { id: number; tree: unknown; deps: Map<string, string> } | { id: number; scan: ReturnType<typeof scanPlan> } | { id: number; match: FileMatch } | { id: number; done: unknown } | { id: number; needWords: string } | { id: number; error: string } | { id: number; need: number };

const KEEP = 32;
const kept = new Map<number, SpinesJson | undefined>();

/** his recent words for the newest key (a new set comes with the first file of a scan after they change) */
let words: { key: string; bySh: Map<string, Set<string>> } | undefined;

parentPort?.on("message", (job: TreeJob | ScanJob | MatchJob | RunJob) => {
  const reply = (r: TreeReply) => parentPort!.postMessage(r);
  if ("run" in job) {
    try {
      return reply({ id: job.id, done: runOffJob(job.run.kind, job.run.args) });
    } catch (e) {
      return reply({ id: job.id, error: (e as Error)?.stack || String(e) });
    }
  }
  if ("match" in job) {
    try {
      const { file, repo, rel, wantedKey, bySh } = job.match;
      if (bySh) words = { key: wantedKey, bySh };
      if (words?.key !== wantedKey) return reply({ id: job.id, needWords: wantedKey });
      return reply({ id: job.id, match: matchFile(fs.readFileSync(file, "utf8"), repo, rel, words.bySh) });
    } catch (e) {
      return reply({ id: job.id, error: (e as Error)?.stack || String(e) });
    }
  }
  if ("scan" in job) {
    try {
      const { plan, repoDir, repoName } = job.scan;
      return reply({ id: job.id, scan: scanPlan(plan, repoDir, repoName) });
    } catch (e) {
      return reply({ id: job.id, error: (e as Error)?.stack || String(e) });
    }
  }
  try {
    let spines: SpinesJson | undefined;
    if (job.sid != null) {
      if ("spines" in job) {
        kept.delete(job.sid);
        kept.set(job.sid, job.spines);
        while (kept.size > KEEP) kept.delete(kept.keys().next().value as number);
      } else if (!kept.has(job.sid)) return reply({ id: job.id, need: job.sid });
      spines = kept.get(job.sid);
    }
    if (job.identity) setIdentity(job.identity);
    const { value, deps } = trackDeps(() => buildTree(job.reposRoot, job.m, spines, job.owner));
    reply({ id: job.id, tree: value, deps });
  } catch (e) {
    reply({ id: job.id, error: (e as Error)?.stack || String(e) });
  }
});
