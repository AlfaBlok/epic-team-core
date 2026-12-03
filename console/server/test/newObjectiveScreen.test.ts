import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDb, type DB } from "../src/db.js";
import { isTenantSafe } from "../src/auth/routeScope.js";
import type { ChangeRunner } from "../src/voice/objectiveChange.js";

/**
 * the social product's New objective screen makes an objective through the one writer (objective_change.py
 * add_objective), like his call, the desk's card and the miner's yes: POST /api/objectives/new/preview gives the read-back
 * and writes nothing; POST /api/objectives/new writes it, his press as his yes. A world's login reaches the route.
 */
let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});

function setup(run: ChangeRunner) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "console-new-objective-"));
  const db: DB = openDb(path.join(dir, "console.db"));
  const app = createApp(db, { auth: "off", voice: { changes: run } });
  cleanup = () => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  const post = (url: string, body: unknown) =>
    app.request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, { incoming: { socket: { remoteAddress: "127.0.0.1" } } });
  return { post };
}

describe("New objective goes through the one writer", () => {
  it("preview plans it (nothing written), create applies it as add_objective; a refusal is a 422 with its reason", async () => {
    const runs: { cmd: string; change: Record<string, unknown> }[] = [];
    const { post } = setup(async (cmd, change) => {
      runs.push({ cmd, change });
      if (change.to === "SocialApp: Bad") return { ok: false, reason: "the name SocialApp: Bad breaks his naming rule" };
      return cmd === "plan" ? { ok: true, readBack: "I'll add the objective SocialApp: Get 5 testers to your list. Shall I?", objective: "socialapp-get-5-testers", objectiveName: "SocialApp: Get 5 testers" } : { ok: true, id: "oc_9", objective: "socialapp-get-5-testers", objectiveName: "SocialApp: Get 5 testers", commit: "abc1234" };
    });
    const body = { name: "Get 5 testers", keyResults: ["5 testers use it every week"], product: "SocialApp" };
    const p = await post("/api/objectives/new/preview", body);
    expect(p.status).toBe(200);
    expect(await p.json()).toMatchObject({ ok: true, readBack: expect.stringMatching(/^I'll add the objective/) });
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ cmd: "plan", change: { kind: "add_objective", to: "SocialApp: Get 5 testers", keyResults: ["5 testers use it every week"] } });
    const c = await post("/api/objectives/new", body);
    expect(c.status).toBe(200);
    expect(await c.json()).toMatchObject({ ok: true, objective: "socialapp-get-5-testers", commit: "abc1234" });
    expect(runs[1]).toMatchObject({ cmd: "apply", change: { kind: "add_objective", yes: "Yes, create it" } });
    const bad = await post("/api/objectives/new/preview", { name: "Bad", keyResults: ["x"], product: "SocialApp" });
    expect(bad.status).toBe(422);
    expect(await bad.json()).toMatchObject({ error: { code: "refused", message: expect.stringMatching(/naming rule/) } });
  });

  it("the routes pass the world gate for his own social workspace", () => {
    expect(isTenantSafe("POST", "/api/objectives/new")).toBe(true);
    expect(isTenantSafe("POST", "/api/objectives/new/preview")).toBe(true);
    expect(isTenantSafe("POST", "/api/objectives/new/other")).toBe(false);
  });
});
