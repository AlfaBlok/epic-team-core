import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDb, type DB } from "../src/db.js";
import { makeRepo, spineText } from "./reviewFixture.js";
import { createAuth, hashPassword } from "../src/auth/identity.js";
import { homeRepo } from "../src/identity.js";
import { objectiveFiles } from "./helpers/objectivesSeed.js";

/**
 * a fresh paid customer workspace showed "Objectives did not load"
 * in its sidebar: GET /api/scorecards answers 403 world_scope to a world with no repo connected (the route scope keeps
 * the home world's objectives from customers), and the sidebar took that refusal for a failed read. The web client now
 * reads that refusal as "no objectives here" (web goalRing.tsx listGoalSets, Layout.test.tsx), so the sidebar lists the
 * workspace's goals (Get set up). And a workspace made from the starter (connected, made = 1) never reads the home
 * world's objectives, not even one the config repo gives its skin's app (it did before this row).
 */
const FRESH = "et-fresh-0001";
const MADE = "et-made-0002";
const OUTSIDE = "203.0.113.9";
let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "console-new-workspace-objectives-"));
  const db: DB = openDb(path.join(dir, "console.db"));
  const line = { label: "One thing", from: "check", check: "k" };
  makeRepo(dir, homeRepo(), {
    "docs/spines/root.md": spineText("PLAN-0", homeRepo(), []),
    ...objectiveFiles({
      pursuits: [
        { id: "house", name: "House: Buy a house", greenWhen: "x", lines: [line] },
        { id: "multi", name: "EpicTeam: Get to MVP", greenWhen: "x", lines: [line], apps: ["console"] },
      ],
    }),
  });
  for (const n of [FRESH, MADE]) makeRepo(dir, n, { "docs/spines/root.md": spineText("PLAN-0", n, []) });
  const app = createApp(db, { auth: "on", read: { reposRoot: dir, seatsFile: path.join(dir, "seats.json"), listThreads: async () => [] } });
  for (const id of [FRESH, MADE])
    db.prepare("INSERT OR IGNORE INTO tenants (id, name, skin, plan, created_at) VALUES (?, ?, 'console', 'team', ?)").run(id, id, new Date().toISOString());
  // a workspace whose own starter repo was pushed to a new GitHub repo (made = 1): it keeps Get set up
  db.prepare("INSERT INTO world_repos (world, repo, dir, connected_at, starter_moved_to, made) VALUES (?, ?, ?, ?, NULL, 1)").run(MADE, "someone/made", path.join(dir, MADE), new Date().toISOString());
  const auth = createAuth(db);
  for (const w of [FRESH, MADE]) {
    const uid = auth.addMember({ email: `owner@${w}.example.com`, tenant: w, role: "owner" });
    db.prepare("UPDATE users SET pw_hash = ? WHERE id = ?").run(hashPassword("correct horse battery"), uid);
  }
  const env = { incoming: { socket: { remoteAddress: OUTSIDE } } };
  const login = async (tenant: string) =>
    (
      (
        await app.request(
          "/api/access/login",
          { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `owner@${tenant}.example.com`, password: "correct horse battery", tenant }) },
          env,
        )
      ).headers.get("set-cookie") ?? ""
    ).split(";")[0];
  const get = async (url: string, cookie: string) => {
    const res = await app.request(url, { headers: { cookie } }, env);
    return { status: res.status, json: (await res.json()) as { nodes?: { name: string }[]; pursuits?: { name: string }[]; error?: { code: string } } };
  };
  cleanup = () => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { login, get };
}

describe("a new customer workspace's sidebar reads its objectives", () => {
  it("a fresh workspace with no repo connected is answered 403 world_scope, which the sidebar reads as no objectives (goalRing listGoalSets)", async () => {
    const t = setup();
    const cookie = await t.login(FRESH);
    expect(cookie).not.toBe("");
    for (const url of ["/api/scorecards", "/api/pursuits"]) {
      const r = await t.get(url, cookie);
      expect(r.status, url).toBe(403);
      expect(r.json.error?.code, url).toBe("world_scope");
    }
  });
  it("a workspace made from the starter never reads the home world's objectives, not even one given to its skin", async () => {
    const t = setup();
    const cookie = await t.login(MADE);
    const cards = await t.get("/api/scorecards", cookie);
    expect(cards.status).toBe(200);
    expect(cards.json.nodes).toEqual([]);
    const ps = await t.get("/api/pursuits", cookie);
    expect(ps.status).toBe(200);
    expect(ps.json.pursuits).toEqual([]);
  });
});
