import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { identity, sites } from "../identity.js";
import type { Deps } from "./fileDeps.js";
import type { MilestoneRef } from "./milestone.js";
import type { SpinesJson } from "./spines.js";
import type { Tree } from "./tree.js";
import type { OwnerInfo } from "../tenancy/owner.js";
import type { MatchJob, RunJob, ScanJob, TreeJob, TreeReply } from "./treeWorkerRun.js";
import { runOffJob } from "./offJobs.js";
import type { FileMatch } from "../desk/requests.js";
import type { ScanPlan, scanPlan } from "../inbox/refsScan.js";

/**
 * milestone trees built off the event loop. `buildTree` is synchronous and reads every spine and ticket file
 * of a milestone: on the main server (load 8, 4 cores) the console's loop was blocked 73 s of a 92 s profile, 38 s of it
 * in tree builds, so every request (wakes, worker launches, the owner's phone app) waited behind them. `buildOff` runs
 * the same build in one worker thread (treeWorker.ts) and resolves with the tree and its file deps, exactly what
 * `trackDeps(() => buildTree(...))` gave on this thread.
 *
 * `available()` is false (callers build inline, as before) when there is no worker bundle next to the server bundle (the
 * tests and tsx runs, unless `CONSOLE_TREE_WORKER=1`), when `CONSOLE_TREE_WORKER=0`, or after the worker failed to start
 * three times in a row. A worker that dies fails its builds in flight (the memo's next read tries again) and is restarted
 * on the next build.
 */
export interface TreeOff {
  available(): boolean;
  buildOff(reposRoot: string, m: MilestoneRef & { title?: string }, spines: SpinesJson | undefined, owner: OwnerInfo): Promise<{ value: Tree; deps: Deps }>;
  /** inbox/refsScan.ts scanPlan on the worker (the spine files read there). */
  scanOff(plan: ScanPlan, repoDir: string, repoName: string): Promise<ReturnType<typeof scanPlan>>;
  /** desk/requests.ts matchFile on the worker (the file read there; his words sent once per change). */
  matchOff(file: string, repo: string, rel: string, wantedKey: string, bySh: Map<string, Set<string>>): Promise<FileMatch>;
  /** a named job of adapters/offJobs.ts on the worker (the scorecards, held posts past their time). */
  runOff<T>(kind: string, args: unknown): Promise<T>;
  stats(): { builds: number; scans: number; matches: number; runs: number; failures: number; starts: number; deaths: number; queued: number };
  close(): void;
}

/** the worker bundle next to the server bundle (dist/treeWorker.mjs), else (tsx, only when asked for) treeWorker-dev.mjs. */
export function treeWorkerFile(env: NodeJS.ProcessEnv = process.env): URL | undefined {
  if (env.CONSOLE_TREE_WORKER === "0") return undefined;
  const here = import.meta.url;
  const candidates = here.endsWith(".mjs") ? [new URL("./treeWorker.mjs", here)] : env.CONSOLE_TREE_WORKER === "1" ? [new URL("./treeWorker-dev.mjs", here)] : [];
  return candidates.find((u) => fs.existsSync(fileURLToPath(u)));
}

export function createTreeOff(file: URL | undefined = treeWorkerFile(), log: (m: string) => void = (m) => console.warn(m)): TreeOff {
  let worker: Worker | undefined;
  let nextId = 1;
  let nextSid = 1;
  let failedStarts = 0;
  let closed = false;
  const st = { builds: 0, scans: 0, matches: 0, runs: 0, failures: 0, starts: 0, deaths: 0 };
  /** spines.py outputs by object: the id the worker keeps it under (reset when a new worker starts). */
  let sids = new WeakMap<object, number>();
  const pending = new Map<number, { job: TreeJob; spines: SpinesJson | undefined; resolve: (v: { value: Tree; deps: Deps }) => void; reject: (e: Error) => void }>();
  const scanning = new Map<number, { resolve: (v: ReturnType<typeof scanPlan>) => void; reject: (e: Error) => void }>();
  const running = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  const matching = new Map<number, { job: MatchJob; bySh: Map<string, Set<string>>; resolve: (v: FileMatch) => void; reject: (e: Error) => void }>();
  /** the words key the running worker holds (reset when a new worker starts) */
  let wordsSent: string | undefined;

  const start = (): Worker | undefined => {
    if (worker || !file || closed || failedStarts >= 3) return worker;
    try {
      const w = new Worker(file, { workerData: { identity: identity(), sites: sites() } });
      st.starts++;
      sids = new WeakMap();
      wordsSent = undefined;
      w.unref();
      w.on("message", (r: TreeReply) => {
        failedStarts = 0;
        const rn = running.get(r.id);
        if (rn) {
          running.delete(r.id);
          if ("done" in r) {
            st.runs++;
            rn.resolve(r.done);
          } else {
            st.failures++;
            rn.reject(new Error("error" in r ? r.error.split("\n")[0] : "tree worker: bad run reply"));
          }
          return;
        }
        const mt = matching.get(r.id);
        if (mt) {
          if ("needWords" in r) {
            // the worker holds other words (a newer scan's, or it restarted): send them again with the file
            w.postMessage({ id: r.id, match: { ...mt.job.match, bySh: mt.bySh } } satisfies MatchJob);
            return;
          }
          matching.delete(r.id);
          if ("match" in r) {
            st.matches++;
            mt.resolve(r.match);
          } else {
            st.failures++;
            mt.reject(new Error("error" in r ? r.error.split("\n")[0] : "tree worker: bad match reply"));
          }
          return;
        }
        const sc = scanning.get(r.id);
        if (sc) {
          scanning.delete(r.id);
          if ("scan" in r) {
            st.scans++;
            sc.resolve(r.scan);
          } else {
            st.failures++;
            sc.reject(new Error("error" in r ? r.error.split("\n")[0] : "tree worker: bad scan reply"));
          }
          return;
        }
        const p = pending.get(r.id);
        if (!p) return;
        if ("need" in r) {
          // the worker let this spines.py output go: send it again with the job
          w.postMessage({ ...p.job, spines: p.spines });
          return;
        }
        pending.delete(r.id);
        if ("error" in r) {
          st.failures++;
          const e = new Error(r.error.split("\n")[0]);
          e.stack = r.error;
          p.reject(e);
        } else {
          st.builds++;
          if ("tree" in r) p.resolve({ value: r.tree as Tree, deps: r.deps });
        }
      });
      const gone = (why: string) => {
        if (worker !== w) return;
        worker = undefined;
        st.deaths++;
        log(`tree worker: ${why}; ${pending.size} build(s) and ${scanning.size + matching.size + running.size} job(s) in flight failed, it restarts on the next build`);
        for (const [id, rn] of running) {
          running.delete(id);
          rn.reject(new Error(`tree worker: ${why}`));
        }
        for (const [id, mt] of matching) {
          matching.delete(id);
          mt.reject(new Error(`tree worker: ${why}`));
        }
        for (const [id, sc] of scanning) {
          scanning.delete(id);
          sc.reject(new Error(`tree worker: ${why}`));
        }
        for (const [id, p] of pending) {
          pending.delete(id);
          p.reject(new Error(`tree worker: ${why}`));
        }
      };
      w.on("error", (e) => {
        failedStarts++;
        gone(`error: ${e.message}`);
      });
      w.on("exit", (code) => gone(`exited (${code})`));
      worker = w;
      return w;
    } catch (e) {
      failedStarts++;
      log(`tree worker: could not start: ${(e as Error).message}`);
      return undefined;
    }
  };

  return {
    available: () => !!file && !closed && failedStarts < 3,
    buildOff(reposRoot, m, spines, owner) {
      const w = start();
      if (!w) return Promise.reject(new Error("tree worker: not running"));
      const id = nextId++;
      const job: TreeJob = { id, reposRoot, m, owner, identity: identity() };
      const msg: TreeJob = { ...job };
      if (spines && typeof spines === "object") {
        let sid = sids.get(spines);
        if (sid == null) {
          sid = nextSid++;
          sids.set(spines, sid);
          msg.spines = spines;
        }
        job.sid = msg.sid = sid;
      }
      return new Promise((resolve, reject) => {
        pending.set(id, { job, spines, resolve, reject });
        try {
          w.postMessage(msg);
        } catch (e) {
          pending.delete(id);
          reject(e as Error);
        }
      });
    },
    scanOff(plan, repoDir, repoName) {
      const w = start();
      if (!w) return Promise.reject(new Error("tree worker: not running"));
      const id = nextId++;
      return new Promise((resolve, reject) => {
        scanning.set(id, { resolve, reject });
        try {
          w.postMessage({ id, scan: { plan, repoDir, repoName } } satisfies ScanJob);
        } catch (e) {
          scanning.delete(id);
          reject(e as Error);
        }
      });
    },
    matchOff(file, repo, rel, wantedKey, bySh) {
      const w = start();
      if (!w) return Promise.reject(new Error("tree worker: not running"));
      const id = nextId++;
      const job: MatchJob = { id, match: { file, repo, rel, wantedKey } };
      const msg: MatchJob = wordsSent === wantedKey ? job : { id, match: { ...job.match, bySh } };
      wordsSent = wantedKey;
      return new Promise((resolve, reject) => {
        matching.set(id, { job, bySh, resolve, reject });
        try {
          w.postMessage(msg);
        } catch (e) {
          matching.delete(id);
          reject(e as Error);
        }
      });
    },
    runOff<T>(kind: string, args: unknown): Promise<T> {
      const w = start();
      if (!w) return Promise.reject(new Error("tree worker: not running"));
      const id = nextId++;
      return new Promise<T>((resolve, reject) => {
        running.set(id, { resolve: resolve as (v: unknown) => void, reject });
        try {
          w.postMessage({ id, run: { kind, args } } satisfies RunJob);
        } catch (e) {
          running.delete(id);
          reject(e as Error);
        }
      });
    },
    stats: () => ({ ...st, queued: pending.size + scanning.size + matching.size + running.size }),
    close() {
      closed = true;
      void worker?.terminate();
      worker = undefined;
    },
  };
}

let shared: TreeOff | undefined;
/** the console's one tree worker (started on the first build). */
export function treeOff(): TreeOff {
  shared ??= createTreeOff();
  return shared;
}

/**
 * run a named job (adapters/offJobs.ts) on the tree worker; with no worker, or when the worker fails or dies,
 * the same function runs here on the main thread, so the caller gets the same answer either way.
 */
export async function runOffOrHere<T>(kind: string, args: unknown, off: TreeOff = treeOff(), log: (m: string) => void = (m) => console.warn(m)): Promise<T> {
  if (off.available()) {
    try {
      return await off.runOff<T>(kind, args);
    } catch (e) {
      log(`tree worker: ${kind} failed (${(e as Error).message}); ran it on the main thread`);
    }
  }
  return runOffJob(kind, args) as T;
}
