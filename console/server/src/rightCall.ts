/**
 * A console API refusal of a wrong call names the right call, so an agent that
 * called it wrong is told how to call it and the failure does not repeat. Counted in 7 days of run transcripts (3 Dec):
 * 455 bodies refused as "invalid request body" (220 finishing reports with outcome "review", "done" or "success"), 114
 * worker briefs over 30000 characters, 98 calls to the public address with no token, ~90 GETs of a path no route serves.
 */
import type { ZodIssue } from "zod";

/** what a finishing report meant by a word that is not a run outcome. */
const OUTCOME_MEANT: Record<string, string> = {
  review: "progressed",
  done: "progressed",
  success: "progressed",
  succeeded: "progressed",
  completed: "progressed",
  complete: "progressed",
  delivered: "progressed",
  released: "progressed",
  shipped: "progressed",
  error: "failed",
  waiting: "blocked",
};

function issueLine(i: ZodIssue): string {
  const at = i.path.join(".") || "body";
  const a = i as ZodIssue & { options?: unknown[]; received?: unknown };
  if (i.code === "invalid_enum_value" && Array.isArray(a.options)) {
    const one = a.options.map((o) => `"${String(o)}"`).join(", ");
    return `${at} is one of ${one}, not "${String(a.received)}"`;
  }
  return `${at}: ${i.message}`;
}

function issueHint(i: ZodIssue): string | undefined {
  const a = i as ZodIssue & { received?: unknown };
  const last = i.path[i.path.length - 1];
  if (i.code === "invalid_enum_value" && last === "outcome") {
    const meant = OUTCOME_MEANT[String(a.received).toLowerCase()];
    return meant
      ? `outcome "${meant}" (a row's status, review or done, is written on the spine row; the run's outcome says only how the wake ended)`
      : `outcome "progressed" when the wake did its work (the row in review or done), "blocked" when it waits on someone, "monitoring" with nextCheckAt, "failed" when it could not`;
  }
  if (i.code === "unrecognized_keys") return `leave out ${(i as ZodIssue & { keys?: string[] }).keys?.map((k) => `"${k}"`).join(", ") ?? "the unknown keys"}`;
  if (i.code === "too_big" && typeof (i as ZodIssue & { maximum?: unknown }).maximum === "number" && (i as ZodIssue & { type?: string }).type === "string")
    return `${i.path.join(".") || "the text"} at most ${(i as ZodIssue & { maximum: number }).maximum} characters (put the long part in a file and link it)`;
  return undefined;
}

/** `invalid request body: <each field>. Right call: …` for a zod refusal (details keep the full issues). */
export function bodyRefusal(issues: ZodIssue[], lead = "invalid request body"): string {
  const shown = issues.slice(0, 4);
  const lines = shown.map(issueLine);
  const hints = [...new Set(shown.map(issueHint).filter((h): h is string => !!h))];
  const fields = [...new Set(shown.map((i) => i.path.join(".") || "body"))];
  const more = issues.length > shown.length ? ` (+${issues.length - shown.length} more in details)` : "";
  const right = hints.length ? `send it again with ${hints.join("; ")}` : `send it again with ${fields.join(", ")} fixed as above`;
  return `${lead}: ${lines.join("; ")}${more}. Right call: ${right}.`;
}

/** the 401 for a call with no login and no token: agents on a team server call the console link, which needs neither. */
export function loginRefusal(path: string): string {
  return `log in to the console (or call with an agent token). Right call: an agent on a team server calls http://127.0.0.1:18750${path} (the console link, no token needed); anywhere else send the header "Authorization: Bearer <your agent token>"`;
}

/** routes a near miss is told about, in order: the first whose words share the most with the asked path wins. */
export function nearRoutes(asked: string, routes: string[], max = 3): string[] {
  const words = (p: string) => p.toLowerCase().replace(/^\/api\//, "").split(/[/\-_?]+/).filter((w) => w && !w.startsWith(":") && !/\d/.test(w));
  const want = new Set(words(asked));
  if (!want.size) return [];
  const scored = [...new Set(routes)]
    .map((r) => {
      const w = words(r);
      const one = (x: string) => x.replace(/s$/, "");
      const hit = w.filter((x) => [...want].some((y) => one(x) === one(y) || (y.length > 3 && (x.startsWith(y) || y.startsWith(x))))).length;
      return { r, hit, len: w.length };
    })
    .filter((x) => x.hit > 0)
    .sort((a, b) => b.hit - a.hit || a.len - b.len || a.r.localeCompare(b.r));
  return scored.slice(0, max).map((x) => x.r);
}

/** `no route GET /api/calls. Right call: GET /api/voice/calls …` from the app's own route list. */
export function noRouteRefusal(method: string, path: string, routes: { method: string; path: string }[]): string {
  const same = routes.filter((r) => r.method === method || r.method === "ALL").map((r) => r.path).filter((p) => p.startsWith("/api/") && !p.includes("*"));
  const near = nearRoutes(path, same);
  const right = near.length
    ? `${near.map((p) => `${method} ${p}`).join(", ")}`
    : `GET /api/worker-rules?repo=<repo>&title=<your task> names the routes a worker uses`;
  return `no route ${method} ${path}. Right call: ${right}`;
}
