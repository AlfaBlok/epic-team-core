import type { Hono } from "hono";
import { DEFAULT_TENANT } from "../db.js";
import { currentAuth } from "../auth/identity.js";
import { sshArgv, type SshTarget } from "../t3/hostDispatcher.js";
import { execFile } from "../spawnHost.js";
import { sites } from "../identity.js";

/**
 * E948-S248 the owner's "Compact now" button (the owner, 3 Dec: "I should also get a, a, a button to compact inbox. ...
 * when I'm online, if I'm on my phone, I want to be able to press that button, and then that is, is triggered ... It may
 * take a few minutes, but it's like an off-sync compaction, UX triggered."). The timed pass (scripts/inbox_compact.py
 * on the worker server) runs every six hours; this runs the same pass for the caller's own world at once, in the
 * background, and says when it is done so his inbox reads again.
 *
 *   POST /api/inbox/compact/now   start the pass for this world (202 running; a second press while it runs: 200, the same run)
 *   GET  /api/inbox/compact/now   this world's last run: idle | running | done | failed, with when and a one-line result
 *
 * Only the world's owner presses it (a session with role owner, or the console host's own trust); an agent token or a
 * member gets 403. A run is the world's alone: the world comes from the request's scope, never from the body.
 * The run state is kept in memory: a console restart forgets a run and the button is free again (the pass itself is
 * safe to run twice: it writes only when a card changed).
 */
export type CompactNowState = "idle" | "running" | "done" | "failed";
export interface CompactNowRun {
  state: CompactNowState;
  startedAt?: string;
  finishedAt?: string;
  /** the pass's last line ("12 cards before, 8 after", "skipped: nothing changed") or the error */
  result?: string;
}

export interface CompactNowDeps {
  /** run the pass for this world and resolve with what it printed; reject on failure */
  run: (world: string) => Promise<string>;
  /** after a run of the home world: pull its checkout so the new docs/inbox/compact.json is read */
  after?: (world: string) => Promise<unknown>;
  now?: () => Date;
  /** a run still "running" after this long is called failed (a lost ssh, a console that missed the end) */
  staleMs?: number;
}

const WORLD = /^[A-Za-z0-9_.-]{1,120}$/;

/** the pass's output as one plain line for the button: "29 cards are now 18", or the last thing it said */
export function resultLine(out: string): string {
  const m = /(\d+) cards before, (\d+) after/.exec(out);
  if (m) return m[1] === m[2] ? `${m[1]} cards, nothing to merge` : `${m[1]} cards are now ${m[2]}`;
  const lines = out
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  return (lines[lines.length - 1] ?? "").replace(/^[^:]{1,140}: /, "").slice(0, 240);
}

/** the caller's world and whether they may press it: the world's owner (session) or the console host's own trust. */
function presser(): { world: string } | { refuse: string } {
  const ctx = currentAuth();
  if (!ctx || ctx.mode === "off") return { world: DEFAULT_TENANT };
  const i = ctx.identity;
  const world = ctx.scope ?? ("tenant" in i ? i.tenant : undefined) ?? DEFAULT_TENANT;
  if (i.kind === "legacy") return { world };
  if (i.kind === "session" && i.role === "owner" && !i.door) return { world };
  return { refuse: "only the workspace's owner compacts its inbox" };
}

export function createCompactNow(d: CompactNowDeps) {
  const runs = new Map<string, CompactNowRun>();
  const now = d.now ?? (() => new Date());
  const staleMs = d.staleMs ?? 20 * 60_000;
  const read = (world: string): CompactNowRun => {
    const r = runs.get(world);
    if (!r) return { state: "idle" };
    if (r.state === "running" && r.startedAt && now().getTime() - Date.parse(r.startedAt) > staleMs) {
      const lost: CompactNowRun = { ...r, state: "failed", finishedAt: now().toISOString(), result: "the run did not report back; press again" };
      runs.set(world, lost);
      return lost;
    }
    return r;
  };
  const start = (world: string): { run: CompactNowRun; started: boolean; done: Promise<void> } => {
    const cur = read(world);
    if (cur.state === "running") return { run: cur, started: false, done: Promise.resolve() };
    const run: CompactNowRun = { state: "running", startedAt: now().toISOString() };
    runs.set(world, run);
    const done = d
      .run(world)
      .then(async (out) => {
        if (d.after) await d.after(world).catch((e) => console.warn(`compact now ${world}: pull after the pass failed: ${(e as Error).message}`));
        runs.set(world, { ...run, state: "done", finishedAt: now().toISOString(), result: resultLine(out) || "done" });
      })
      .catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e);
        console.warn(`compact now ${world}: ${msg}`);
        runs.set(world, { ...run, state: "failed", finishedAt: now().toISOString(), result: msg.slice(0, 240) });
      });
    return { run, started: true, done };
  };
  return { read, start };
}

export function mountCompactNow(api: Hono, c: ReturnType<typeof createCompactNow>) {
  api.get("/inbox/compact/now", (ctx) => {
    const p = presser();
    if ("refuse" in p) return ctx.json({ error: { code: "owner_only", message: p.refuse } }, 403);
    return ctx.json({ world: p.world, ...c.read(p.world) });
  });
  api.post("/inbox/compact/now", (ctx) => {
    const p = presser();
    if ("refuse" in p) return ctx.json({ error: { code: "owner_only", message: p.refuse } }, 403);
    if (!WORLD.test(p.world)) return ctx.json({ error: { code: "validation_error", message: "no such world" } }, 400);
    const { run, started } = c.start(p.world);
    return ctx.json({ world: p.world, ...run }, started ? 202 : 200);
  });
}

/**
 * the ssh argv that runs one world's pass on the worker server: the site's `compactNowCmd` (a command line on that server
 * that takes the world as its last word: it waits for the timed pass's lock, brings its checkout to the newest commit and
 * runs the pass for that world), the world quoted after it. No command set: this console cannot run it.
 */
export function compactNowArgv(t: SshTarget, world: string, cmd = process.env.CONSOLE_COMPACT_NOW_CMD || sites().compactNowCmd): string[] {
  if (!WORLD.test(world)) throw new Error("no such world");
  if (!cmd) throw new Error("this console has no compaction command for the worker server");
  return sshArgv(t, cmd, [world]);
}

/** run the pass over ssh, at most 20 minutes; the output's tail is the answer */
export function sshCompactNow(t: SshTarget, timeoutMs = 20 * 60_000): (world: string) => Promise<string> {
  return (world) =>
    new Promise((resolve, reject) =>
      execFile("ssh", compactNowArgv(t, world), { timeout: timeoutMs, encoding: "utf8", maxBuffer: 4 << 20 }, (err, stdout, stderr) =>
        err ? reject(new Error((String(stderr).trim().split("\n").pop() || err.message).slice(0, 200))) : resolve(String(stdout)),
      ),
    );
}
