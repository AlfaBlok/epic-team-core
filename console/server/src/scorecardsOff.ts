import fs from "node:fs";
import path from "node:path";
import { resolveRepo } from "./adapters/repos.js";
import { registerOffJob } from "./adapters/offJobs.js";
import { SCORECARD_DIR, buildScorecards, createSpineFileReader, createWorkFinder, type ScorecardsBody } from "./scorecards.js";

/**
 * the home world's objectives scorecards built off the console's thread. `buildScorecards` reads every spine
 * an objective names, its scorecard file and the rows its key results point at, synchronously: 3.0 s per 5 min on the
 * production console's thread (profile 29 Nov 11:59Z). The job takes plain data (the objectives with their milestones,
 * already joined on the main thread, which holds the store) and answers the body and the files it read, so the main
 * thread's kept-scorecards change check stats the same files as before.
 *
 * Its readers live as long as the thread (the spine reader's mtime cache, the work finder's kept answers), one per
 * repos root, as the main thread's did.
 */
export interface ScorecardsJob {
  body: Parameters<typeof buildScorecards>[0];
  reposRoot: string;
  /** the home checkout (docs/scorecards/<id>.json are read there); undefined = none. */
  homeDir?: string;
  homeRepo?: string;
}
export interface ScorecardsDone {
  body: ScorecardsBody;
  /** every spine file the readers hold (absolute paths). */
  files: string[];
}

const readers = new Map<string, { spine: ReturnType<typeof createSpineFileReader>; work: ReturnType<typeof createWorkFinder> }>();

export function scorecardsJob(j: ScorecardsJob): ScorecardsDone {
  let r = readers.get(j.reposRoot);
  if (!r) {
    const dirOf = (name: string) => resolveRepo(j.reposRoot, name)?.path;
    const spine = createSpineFileReader(dirOf);
    r = { spine, work: createWorkFinder(dirOf, spine) };
    readers.set(j.reposRoot, r);
  }
  const file = (id: string) => {
    if (!j.homeDir || !/^[\w-]{1,80}$/.test(id)) return undefined;
    try {
      return fs.readFileSync(path.join(j.homeDir, SCORECARD_DIR, `${id}.json`), "utf8");
    } catch {
      return undefined;
    }
  };
  const body = buildScorecards(j.body, r.spine, { file, work: r.work, homeRepo: j.homeRepo });
  return { body, files: r.spine.files() };
}

registerOffJob("scorecards", (a) => scorecardsJob(a as ScorecardsJob));
