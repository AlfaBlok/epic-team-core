/**
 * a console checkout that a plain `git pull --ff-only` cannot move follows main again by itself.
 *
 * Seen 2026-11-15: the console's own code-repo checkout on the main server sat 84 commits behind main, held by one console
 * commit whose change main already had; on the worker server pre-wake pulls failed every few wakes with "Cannot
 * fast-forward to multiple branches" (a second fetch rewrote FETCH_HEAD under the pull) or "local changes would be
 * overwritten". After the usual pull (and its lock retry and stale-lock heal) fails, `recoverPull`:
 *
 * 1. fetches the upstream branch and merges `origin/<branch>` by name (never FETCH_HEAD, so a parallel fetch cannot
 *    turn it into "multiple branches"); a lock or a racing fetch is tried once more after a pause;
 * 2. untracked files main is adding are removed only when they already hold main's exact bytes (nothing lost);
 *    any other untracked file in the way stops it;
 * 3. uncommitted edits (other sessions' work in progress in a shared checkout) are never stashed (twice on
 *    3 Dec a worker wrote again between the stash and its pop, the pop failed and their pages vanished into a
 *    console-sync stash). The rule is scripts/shared_pull.py's: an edit in a file main did not change stays
 *    in place through the move; one already holding main's bytes is let go; any other edit in a file main changed
 *    skips this pass, named;
 * 4. local commits main lacks are kept only when each is the console's own (its trailer) or its change is already in
 *    main (applying it to main changes nothing, so it is dropped); a person's or an agent's own unpushed commit stops
 *    it. The console's own are replayed onto main in git's object store (merge-tree + commit-tree), never a rebase or
 *    an autostash, and HEAD moves once (`checkout -B`, `merge --ff-only`), which git itself refuses, touching nothing,
 *    when a file it must change holds a local edit.
 *
 * Never `reset`, never a force, never a stash: what it did not write stays in the working tree byte for byte. Every
 * step runs through `git`, so the worker server path is the same over ssh.
 */

/** Runs `git <args>` in the checkout; resolves with stdout, rejects with an Error whose message is git's reason. */
export type GitIn = (args: string[]) => Promise<string>;

export type Recovered = { ok: true; did: string } | { ok: false; reason: string; tried: boolean };

/** The console's commit trailer (spineWrite.ts CONSOLE_TRAILER; kept here as a literal to avoid an import cycle). */
export const CONSOLE_COMMIT_TRAILER = "Console-Write: spine-writer";

const LOCKISH = /index\.lock|\.lock': File exists|cannot lock ref|another git process|Cannot fast-forward to multiple branches|FETCH_HEAD|shallow file has changed/i;

const ok = async (git: GitIn, args: string[]) =>
  git(args).then(
    (out) => ({ ok: true as const, out: out.trim() }),
    (e) => ({ ok: false as const, out: "", err: (e as Error).message }),
  );

export interface RecoverOptions {
  /** pause before the one retry of a step another git process got in the way of (ms). */
  retryMs?: number;
  /** stash message suffix (time), for tests. */
  now?: () => Date;
}

/**
 * which script left each file in the way, so the reason names the writer to fix (a shared checkout once sat 7 behind
 * for 25 min over two files a script wrote and never committed, and the reason named only the files). A writer that
 * commits through a shared-write helper signs its commits `Written-by: <script>`; else the file's last commit subject
 * says who wrote it last. At most three files.
 */
export async function whoLeft(git: GitIn, files: string[]): Promise<string> {
  const parts: string[] = [];
  for (const f of files.slice(0, 3)) {
    const r = await ok(git, ["log", "-1", "--format=%(trailers:key=Written-by,valueonly,separator=%x2C )%x1f%s", "--", f]);
    const [by, subject] = (r.ok ? r.out : "").split("\x1f").map((x) => (x ?? "").trim());
    parts.push(by ? `${f} by ${by}` : subject ? `${f}, last written by “${subject.slice(0, 90)}”` : `${f}, never committed`);
  }
  return parts.length ? `left by: ${parts.join("; ")}${files.length > 3 ? `; ${files.length - 3} more` : ""}` : "";
}

export async function recoverPull(git: GitIn, o: RecoverOptions = {}): Promise<Recovered> {
  const retryMs = o.retryMs ?? 2_000;
  const step = async (args: string[]) => {
    let r = await ok(git, args);
    if (!r.ok && LOCKISH.test(r.err)) {
      await new Promise((x) => setTimeout(x, retryMs));
      r = await ok(git, args);
    }
    return r;
  };
  const no = (reason: string, tried = true): Recovered => ({ ok: false, reason, tried });

  // which branch, following which upstream (only a branch with an origin upstream is ours to move)
  const branch = await ok(git, ["symbolic-ref", "--short", "-q", "HEAD"]);
  if (!branch.ok || !branch.out) return no("not on a branch (detached HEAD), left as is", false);
  const up = await ok(git, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  const m = up.ok ? /^([^/]+)\/(.+)$/.exec(up.out) : null;
  if (!m) return no(`${branch.out} has no upstream branch, left as is`, false);
  const [upstream, remote, rbranch] = [m[0], m[1], m[2]];
  const busy = await ok(git, ["rev-parse", "-q", "--verify", "REBASE_HEAD"]);
  if (busy.ok && busy.out) return no("a rebase is in progress in the checkout, left as is");

  const fetched = await step(["fetch", "-q", remote, `+refs/heads/${rbranch}:refs/remotes/${remote}/${rbranch}`]);
  if (!fetched.ok) return no(`fetch ${upstream} failed: ${fetched.err}`);
  const lr = await ok(git, ["rev-list", "--left-right", "--count", `HEAD...${upstream}`]);
  const [ahead, behind] = lr.out.split(/\s+/).map(Number);
  if (!lr.ok || Number.isNaN(ahead) || Number.isNaN(behind)) return no(`cannot compare with ${upstream}: ${lr.ok ? lr.out : lr.err}`);
  if (behind === 0) return { ok: true, did: ahead ? `nothing to pull (${ahead} local commit(s) ahead of ${upstream})` : `already at ${upstream}` };
  const did: string[] = [`fetched ${upstream}`];

  // local commits main lacks: each must be the console's own or already in main
  let dropped = 0;
  const inMainSet = new Set<string>();
  const shas = ahead > 0 ? (await ok(git, ["rev-list", "--reverse", `${upstream}..HEAD`])).out.split("\n").filter(Boolean) : [];
  if (ahead > 0) {
    const tree = (await ok(git, ["rev-parse", `${upstream}^{tree}`])).out;
    for (const c of shas) {
      const body = await ok(git, ["log", "-1", "--format=%P%x1f%s%x1f%B", c]);
      const [parents, subject, msg] = body.out.split("\x1f");
      const parentList = (parents ?? "").trim().split(/\s+/).filter(Boolean);
      // applying c on main gives main's own tree: its change is already there
      const inMain = parentList.length === 1 && (await ok(git, ["merge-tree", "--write-tree", "--merge-base", parentList[0], upstream, c])).out.split("\n")[0] === tree;
      if (inMain) {
        dropped++;
        inMainSet.add(c);
      }
      else if (!(msg ?? "").includes(CONSOLE_COMMIT_TRAILER)) return no(`local commit ${c.slice(0, 8)} “${subject ?? ""}” is not on ${upstream} and not the console's: push or rebase it (left as is)`);
    }
  }

  // which files main changed since this checkout's base: only those can clash with a session's work here
  const base = await ok(git, ["merge-base", "HEAD", upstream]);
  if (!base.ok || !base.out) return no(`cannot find where HEAD and ${upstream} part: ${base.ok ? "no common commit" : base.err}`);
  const incoming = new Set((await ok(git, ["diff", "--name-only", "-z", base.out, upstream])).out.split("\0").filter(Boolean));
  const theirs = async (p: string) => (await ok(git, ["rev-parse", "-q", "--verify", `${upstream}:${p}`])).out;
  const sameAsMain = async (p: string) => {
    const want = await theirs(p);
    const mine = want ? (await ok(git, ["hash-object", "--", p])).out : "";
    return !!want && mine === want;
  };

  // untracked files main is about to add
  const added = (await ok(git, ["diff", "--name-only", "--diff-filter=A", "-z", "HEAD", upstream])).out.split("\0").filter(Boolean);
  if (added.length) {
    const untracked = (await ok(git, ["ls-files", "-o", "--exclude-standard", "-z", "--", ...added.slice(0, 500)])).out.split("\0").filter(Boolean);
    const same: string[] = [];
    for (const p of untracked) {
      if (!(await sameAsMain(p))) return no(`untracked ${p} differs from the file ${upstream} adds (kept, nothing removed); ${await whoLeft(git, [p])}`);
      same.push(p);
    }
    if (same.length) {
      const c = await ok(git, ["clean", "-q", "-f", "--", ...same]);
      if (!c.ok) return no(`could not clear untracked ${same.join(", ")}: ${c.err}`);
      did.push(`cleared untracked ${same.join(", ")} (main's exact bytes)`);
    }
  }

  // uncommitted edits (other sessions' work in progress): never stashed. An edit in a file main did not
  // change rides the move in place; one whose bytes are already main's is let go (main brings them back); any other
  // edit in a file main changed skips this pass, named, with nothing moved.
  // untrimmed: a trim would eat the first entry's leading status space (" M x")
  const st = await git(["status", "--porcelain=v1", "-z", "-uno"]).then((out) => ({ ok: true as const, out }), (e) => ({ ok: false as const, err: (e as Error).message }));
  if (!st.ok) return no(`git status failed: ${st.err}`);
  const dirty: string[] = [];
  const entries = st.out.split("\0");
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.length < 4) continue;
    dirty.push(e.slice(3));
    if (/[RC]/.test(e.slice(0, 2)) && entries[i + 1]) dirty.push(entries[++i]); // a rename's old path
  }
  const touched = dirty.filter((p) => incoming.has(p));
  const redundant: string[] = [];
  const clash: string[] = [];
  for (const p of touched) ((await sameAsMain(p)) ? redundant : clash).push(p);
  if (clash.length) return no(`local edits in ${clash.slice(0, 3).join(", ")}${clash.length > 3 ? ` (+${clash.length - 3})` : ""} clash with ${upstream} (kept, nothing reset, nothing stashed, the pull skips this pass); ${await whoLeft(git, clash)}`);

  // where HEAD goes: main, or main plus the console's own commits replayed on it in git's object store (no rebase, so
  // no autostash and no working tree touched until the one move)
  let target = upstream;
  let replayed = 0;
  if (ahead > 0) {
    let tip = (await ok(git, ["rev-parse", upstream])).out;
    for (const c of shas) {
      if (inMainSet.has(c)) continue;
      const parents = (await ok(git, ["log", "-1", "--format=%P", c])).out.split(/\s+/).filter(Boolean);
      if (parents.length !== 1) return no(`local commit ${c.slice(0, 8)} is a merge, left as is`);
      const tr = await ok(git, ["merge-tree", "--write-tree", "--merge-base", parents[0], tip, c]);
      if (!tr.ok) return no(`console commit ${c.slice(0, 8)} does not apply on ${upstream} (left as is): ${tr.err}`);
      const tree = tr.out.split("\n")[0];
      if (tree === (await ok(git, ["rev-parse", `${tip}^{tree}`])).out) {
        dropped++;
        continue;
      }
      const [an, ae] = (await ok(git, ["log", "-1", "--format=%an%x1f%ae", c])).out.split("\x1f");
      const msg = (await ok(git, ["log", "-1", "--format=%B", c])).out;
      const nc = await ok(git, ["-c", `author.name=${an}`, "-c", `author.email=${ae}`, "commit-tree", tree, "-p", tip, "-m", msg]);
      if (!nc.ok) return no(`could not replay console commit ${c.slice(0, 8)}: ${nc.err}`);
      tip = nc.out;
      replayed++;
    }
    target = tip;
  }

  // the one move: git itself refuses it, touching nothing, if a file it must change holds a local edit by now
  for (const p of redundant) await ok(git, ["checkout", "-q", "HEAD", "--", p]);
  const move = ahead > 0 ? await step(["checkout", "-q", "-B", branch.out, target]) : await step(["merge", "-q", "--ff-only", upstream]);
  if (!move.ok) {
    for (const p of redundant) await ok(git, ["restore", `--source=${upstream}`, "--worktree", "--", p]);
    return no(`${ahead > 0 ? "move" : "fast-forward"} onto ${upstream} refused, nothing moved, every local file left in place: ${move.err}`);
  }
  if (ahead > 0) did.push([dropped && `dropped ${dropped} local commit(s) already on ${upstream}`, replayed && `rebased ${replayed} console commit(s) onto ${upstream}`].filter(Boolean).join(", ") || `dropped ${ahead} local commit(s) already on ${upstream}`);
  else did.push(`fast-forwarded ${behind} commit(s)`);
  if (redundant.length) did.push(`let go of ${redundant.join(", ")} (main's exact bytes)`);
  const kept = dirty.length - redundant.length;
  if (kept) did.push(`left ${kept} file(s) with local edits in place (${await whoLeft(git, dirty.filter((p) => !redundant.includes(p)))})`);
  return { ok: true, did: did.join("; ") };
}
