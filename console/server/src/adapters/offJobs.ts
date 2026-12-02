/**
 * named jobs the tree worker runs off the console's thread (besides trees, scans and matches): a job is a
 * plain function of plain data (structured-cloneable in and out), registered by name in the module that owns it. The
 * worker bundle imports those modules, so the same function is there; the main thread calls it inline when there is no
 * worker or the worker fails (adapters/treeOff.ts runOff), so both give the same answer.
 *
 * Registered: "scorecards" (scorecardsOff.ts, the objectives scorecards build), and in the hosted layer
 * "postsExpireHeld" (social/write.ts, the held posts whose time passed).
 */
export type OffJob = (args: any) => unknown;
const jobs = new Map<string, OffJob>();

export function registerOffJob(kind: string, fn: OffJob): void {
  jobs.set(kind, fn);
}

export function runOffJob(kind: string, args: unknown): unknown {
  const fn = jobs.get(kind);
  if (!fn) throw new Error(`no off job ${kind}`);
  return fn(args);
}

export const hasOffJob = (kind: string) => jobs.has(kind);
