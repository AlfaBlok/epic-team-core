import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { DEFAULT_TENANT, openDb, type DB } from "../src/db.js";
import { makeRepo, spineText } from "./reviewFixture.js";
import { createAuth, hashPassword } from "../src/auth/identity.js";
import { homeRepo, socialProduct } from "../src/identity.js";
import { objectiveFiles } from "./helpers/objectivesSeed.js";
import { liveMeasuredAt } from "../src/scorecards.js";

/**
 * GET /api/scorecards is one kept answer for every reader, but it was built inside whichever request asked
 * first, and the store reads only that caller's world. Built from his social world it lost the home world's milestones,
 * built from the home world it lost the social world's: each epic's milestone and teams blinked between builds, so the
 * 1.18 MB answer (and its ETag) changed every few minutes. Now it is built as the console, from the owner's own worlds.
 */
const SOCIAL = "own-social";
const CUSTOMER = "a-customer";
const OUTSIDE = "203.0.113.7";
let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});

type Node = { name: string; milestoneId?: string; children?: Node[] };

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "console-scorecards-every-world-"));
  const db: DB = openDb(path.join(dir, "console.db"));
  const line = { label: "One thing", from: "check", check: "k" };
  makeRepo(dir, homeRepo(), {
    "docs/spines/root.md": spineText("PLAN-0", homeRepo(), []),
    ...objectiveFiles({
      pursuits: [
        {
          id: "social-launch",
          name: `${socialProduct()}: Launch ${socialProduct()}`,
          greenWhen: "x",
          lines: [line],
          epics: [
            { repo: "home-code", spine: "docs/spines/root.md" },
            { repo: "social-campaign", spine: "docs/spines/root.md" },
            { repo: "customer-repo", spine: "docs/spines/root.md" },
          ],
        },
      ],
    }),
  });
  for (const n of ["home-code", "social-campaign", "customer-repo"]) makeRepo(dir, n, { "docs/spines/root.md": spineText("PLAN-0", n, []) });
  const app = createApp(db, { auth: "on", read: { reposRoot: dir, seatsFile: path.join(dir, "seats.json"), listThreads: async () => [] } });
  const at = new Date().toISOString();
  db.prepare("INSERT OR IGNORE INTO tenants (id, name, skin, plan, created_at) VALUES (?, ?, 'social', 'internal', ?)").run(SOCIAL, SOCIAL, at);
  db.prepare("INSERT OR IGNORE INTO tenants (id, name, skin, plan, created_at) VALUES (?, ?, 'console', 'team', ?)").run(CUSTOMER, CUSTOMER, at);
  const ms = db.prepare("INSERT INTO milestones (id, title, repo, path, owner, paused, created_at, tenant_id) VALUES (?, ?, ?, 'docs/spines/root.md', '', 0, ?, ?)");
  ms.run("ms_home", "Home code", "home-code", at, DEFAULT_TENANT);
  ms.run("ms_social", "Social campaign", "social-campaign", at, SOCIAL);
  ms.run("ms_customer", "A customer's repo", "customer-repo", at, CUSTOMER);
  const auth = createAuth(db);
  let uid = "";
  for (const w of [DEFAULT_TENANT, SOCIAL]) uid = auth.addMember({ email: "owner@example.com", tenant: w, role: "owner" });
  db.prepare("UPDATE users SET pw_hash = ? WHERE id = ?").run(hashPassword("correct horse battery"), uid);
  const env = { incoming: { socket: { remoteAddress: OUTSIDE } } };
  const login = async (tenant: string) =>
    ((await app.request("/api/access/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "owner@example.com", password: "correct horse battery", tenant }) }, env)).headers.get("set-cookie") ?? "").split(";")[0];
  const cards = async (cookie: string) => {
    const res = await app.request("/api/scorecards", { headers: { cookie } }, env);
    expect(res.status).toBe(200);
    return (await res.json()) as { nodes: Node[] };
  };
  cleanup = () => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { login, cards };
}

/** each epic's milestone, by its repo (the objective itself carries its first epic's). */
const milestonesOf = (nodes: Node[]) => Object.fromEntries(nodes.flatMap((n) => (n.children ?? []).map((e) => [(e as Node & { repo?: string }).repo ?? e.name, e.milestoneId ?? null])));
const WANT = { "home-code": "ms_home", "social-campaign": "ms_social", "customer-repo": null };

describe("the scorecards are the same whichever world asks first", () => {
  it("a build started from his social world still carries the home world's milestone, and never a customer's", async () => {
    const t = setup();
    const fromSocial = await t.cards(await t.login(SOCIAL));
    expect(milestonesOf(fromSocial.nodes)).toEqual(WANT);
    const fromHome = await t.cards(await t.login(DEFAULT_TENANT));
    expect(milestonesOf(fromHome.nodes)).toEqual(WANT);
  });
});

describe("a live reading keeps its time while it reads the same", () => {
  it("keeps the stamp for an unchanged answer up to an hour, and stamps a changed one", () => {
    const t0 = Date.parse("2026-12-07T13:00:00Z");
    const a = { value: "12 testers", state: "amber" };
    expect(liveMeasuredAt("kr:test-a", a, t0)).toBe("2026-12-07T13:00:00.000Z");
    expect(liveMeasuredAt("kr:test-a", a, t0 + 3 * 60_000)).toBe("2026-12-07T13:00:00.000Z");
    expect(liveMeasuredAt("kr:test-a", { ...a, value: "13 testers" }, t0 + 6 * 60_000)).toBe("2026-12-07T13:06:00.000Z");
    expect(liveMeasuredAt("kr:test-a", { ...a, value: "13 testers" }, t0 + 6 * 60_000 + 3600_000)).toBe("2026-12-07T14:06:00.000Z");
  });
});
