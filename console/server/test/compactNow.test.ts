import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { runWithAuth, type AuthContext } from "../src/auth/identity.js";
import { isDoorSafe, isTenantSafe } from "../src/auth/routeScope.js";
import { DEFAULT_TENANT } from "../src/db.js";
import { compactNowArgv, createCompactNow, mountCompactNow, resultLine } from "../src/inbox/compactNow.js";

// E948-S248 (the owner, 3 Dec: "I should also get a, a, a button to compact inbox ... It may take a few minutes,
// but it's like an off-sync compaction, UX triggered"): the button runs the pass for his own world in the background.
const SOCIAL = "social-sam";
const owner = (tenant: string): AuthContext["identity"] => ({ kind: "session", tenant, userId: "u1", email: "o@x", name: "O", role: "owner" });

function setup(o: { run?: (w: string) => Promise<string> } = {}) {
  const calls: string[] = [];
  const pulled: string[] = [];
  let finish: (out: string) => void = () => undefined;
  const run = o.run ?? ((w: string) => (calls.push(w), new Promise<string>((r) => (finish = r))));
  const c = createCompactNow({ run, after: async (w) => void pulled.push(w) });
  const api = new Hono();
  mountCompactNow(api, c);
  const app = new Hono().route("/api", api);
  const as = (identity: AuthContext["identity"], method: "GET" | "POST") =>
    runWithAuth({ mode: "on", identity, scope: "tenant" in identity ? identity.tenant : undefined }, async () => app.request("/api/inbox/compact/now", { method }));
  return { calls, pulled, as, finish: (out: string) => finish(out) };
}

describe("Compact now (E948-S248)", () => {
  it("a press starts the pass for the presser's own world, once, and says running until it ends", async () => {
    const t = setup();
    const r = await t.as(owner(SOCIAL), "POST");
    expect(r.status).toBe(202);
    expect(await r.json()).toMatchObject({ world: SOCIAL, state: "running" });
    // a second press while it runs is the same run, not a second pass
    const again = await t.as(owner(SOCIAL), "POST");
    expect(again.status).toBe(200);
    expect(t.calls).toEqual([SOCIAL]);
    expect(await (await t.as(owner(SOCIAL), "GET")).json()).toMatchObject({ state: "running" });
    // another world sees nothing of it
    expect(await (await t.as(owner(DEFAULT_TENANT), "GET")).json()).toMatchObject({ world: DEFAULT_TENANT, state: "idle" });
    t.finish(`${SOCIAL} (Social): 71 cards before, 64 after (65 held posts keep their own card)\n${SOCIAL}: record kept by the console (3 topics)`);
    await new Promise((r) => setTimeout(r, 5));
    const done = await (await t.as(owner(SOCIAL), "GET")).json();
    expect(done).toMatchObject({ state: "done", result: "71 cards are now 64" });
    expect(t.pulled).toEqual([SOCIAL]);
  });

  it("a failed pass says so and the button is free again", async () => {
    const t = setup({ run: () => Promise.reject(new Error("ssh: connect timed out")) });
    await t.as(owner(SOCIAL), "POST");
    await new Promise((r) => setTimeout(r, 5));
    expect(await (await t.as(owner(SOCIAL), "GET")).json()).toMatchObject({ state: "failed", result: "ssh: connect timed out" });
    expect((await t.as(owner(SOCIAL), "POST")).status).toBe(202);
  });

  it("only the world's owner presses it: a member or an agent token gets 403", async () => {
    const t = setup();
    expect((await t.as({ kind: "session", tenant: SOCIAL, userId: "u2", email: "m@x", name: "M", role: "member" }, "POST")).status).toBe(403);
    expect((await t.as({ kind: "token", tenant: SOCIAL, tokenId: "t", label: "agent" }, "POST")).status).toBe(403);
    expect(t.calls).toEqual([]);
  });

  it("every workspace's inbox reaches it (both route lists)", () => {
    expect(isTenantSafe("POST", "/api/inbox/compact/now")).toBe(true);
    expect(isTenantSafe("GET", "/api/inbox/compact/now")).toBe(true);
    expect(isDoorSafe("POST", "/api/inbox/compact/now")).toBe(true);
  });

  it("the remote command is the site's command with the world quoted as its last word; none set: it cannot run", () => {
    const argv = compactNowArgv({ ssh: "sam@host1", knownHosts: "/k" }, SOCIAL, "run-compact --lock /tmp/x");
    expect(argv[argv.length - 1]).toBe(`run-compact --lock /tmp/x ${SOCIAL}`);
    expect(argv[argv.length - 2]).toBe("sam@host1");
    expect(() => compactNowArgv({ ssh: "x", knownHosts: "/k" }, "a; rm -rf /", "run-compact")).toThrow("no such world");
    expect(() => compactNowArgv({ ssh: "x", knownHosts: "/k" }, SOCIAL, "")).toThrow("no compaction command");
  });

  it("the one line says it plainly", () => {
    expect(resultLine("home: 29 cards before, 18 after (Kernel: Keep clear priorities 7 as one card, 2 apart)\nhome: 29 open cards, ...\nwrote docs/inbox/compact.json")).toBe("29 cards are now 18");
    expect(resultLine("home: 12 cards before, 12 after (nothing to merge)\nhome: skipped: nothing changed since 2026-12-03T10:00Z")).toBe("12 cards, nothing to merge");
    expect(resultLine("the world list failed")).toBe("the world list failed");
  });
});
