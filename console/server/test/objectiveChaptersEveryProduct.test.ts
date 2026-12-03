import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_TENANT, openDb } from "../src/db.js";
import { actsAsHomeWorld, judge } from "../src/auth/routeScope.js";
import type { Identity } from "../src/auth/identity.js";

/**
 * The owner's words (three screenshots): in his social workspace an objective's Personas tab answered "no route or id
 * /api/milestones/ms_… in this world" and Blueprint and Learnings "this part of the console is not available in this
 * world yet". Every objective is on his one list in the home workspace, so its chapters
 * read there from every product: his owner login in his own other workspace (plan internal) runs a chapter read, or any
 * call naming a home id, as the home workspace (auth/gate.ts). A customer's workspace, a member, a door login and an
 * agent token stay as they were; his own workspace's own milestones stay its own.
 */
function db() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "console-chapters-"));
  const d = openDb(path.join(dir, "console.db"));
  const at = new Date().toISOString();
  d.prepare("INSERT INTO tenants (id, name, skin, plan, created_at) VALUES ('own-social', 'own', 'social', 'internal', ?)").run(at);
  d.prepare("INSERT INTO tenants (id, name, skin, plan, created_at) VALUES ('customer', 'c', 'console', 'team', ?)").run(at);
  d.prepare("INSERT INTO milestones (id, title, repo, path, created_at, tenant_id) VALUES ('ms_home', 'home', 'r', 'docs/spines/root.md', ?, ?)").run(at, DEFAULT_TENANT);
  d.prepare("INSERT INTO milestones (id, title, repo, path, created_at, tenant_id) VALUES ('ms_social', 'social', 'r', 'docs/spines/root.md', ?, 'own-social')").run(at);
  return d;
}
const session = (tenant: string, role: "owner" | "member" = "owner", door?: true): Identity => ({ kind: "session", tenant, userId: "u", email: "e@x", name: "n", role: role as never, ...(door ? { door } : {}) });
/** what the gate does: judge the call as the home workspace when actsAsHomeWorld says so. */
const gate = (d: ReturnType<typeof db>, who: Identity, method: string, p: string, milestoneId?: string) =>
  judge(d, actsAsHomeWorld(d, who, method, p, milestoneId) ? ({ ...who, tenant: DEFAULT_TENANT } as Identity) : who, method, p);

// every chapter tab's reads (each seen failing on a copy of the console, the owner's social login)
const CHAPTER_CALLS: [string, string, string?][] = [
  ["GET", "/api/milestones/ms_home"], // Personas (his screenshot)
  ["GET", "/api/milestones/ms_home/chat/messages"], // Chat
  ["POST", "/api/milestones/ms_home/chat/messages"], // Chat: his message
  ["GET", "/api/milestones/ms_home/voice/state"], // Chat: the call button
  ["GET", "/api/pursuits/goal-1/blueprint"], // Blueprint (his screenshot)
  ["GET", "/api/learnings/goal-1"], // Learnings (his screenshot)
  ["GET", "/api/scorecards/goal-1/where-we-are"], // Context
  ["GET", "/api/trackers/goal-1"], // Trackers
  ["GET", "/api/consumption/goal-1"], // Consumption
  ["GET", "/api/persona-log/goal-1"], // Log
  ["GET", "/api/pages"], // Pages
  ["GET", "/api/pages/pinned"],
  ["GET", "/api/totems"],
  ["GET", "/api/managers"],
  ["GET", "/api/priority-mode"],
  ["GET", "/api/assignments", "ms_home"], // Personas: who wakes on it
  ["GET", "/api/personas", "ms_home"],
  ["GET", "/api/runs", "ms_home"], // Personas and Log: its runs
];

describe("every chapter tab of an objective works in every product", () => {
  const d = db();
  it("before: his social login met 404 and 403 on the chapters", () => {
    expect(judge(d, session("own-social"), "GET", "/api/milestones/ms_home")).toMatchObject({ allow: false, status: 404 });
    expect(judge(d, session("own-social"), "GET", "/api/pursuits/goal-1/blueprint")).toMatchObject({ allow: false, status: 403 });
  });
  it.each(CHAPTER_CALLS)("his owner login in his own social workspace: %s %s", (method, p, of) => {
    expect(gate(d, session("own-social"), method, p, of)).toEqual({ allow: true });
  });
  it("a customer's workspace, a member, a door login and an agent token stay refused", () => {
    for (const who of [session("customer"), session("own-social", "member"), session("own-social", "owner", true), { kind: "token", tenant: "own-social", tokenId: "t", label: "x" } as Identity]) {
      expect(gate(d, who, "GET", "/api/milestones/ms_home")).toMatchObject({ allow: false, status: 404 });
      expect(gate(d, who, "GET", "/api/pursuits/goal-1/blueprint")).toMatchObject({ allow: false });
    }
  });
  it("his own workspace's own milestones and other calls stay its own", () => {
    expect(actsAsHomeWorld(d, session("own-social"), "GET", "/api/milestones/ms_social")).toBe(false);
    expect(actsAsHomeWorld(d, session("own-social"), "GET", "/api/campaigns")).toBe(false);
    expect(actsAsHomeWorld(d, session("own-social"), "GET", "/api/runs", "ms_social")).toBe(false);
    expect(actsAsHomeWorld(d, session(DEFAULT_TENANT), "GET", "/api/pages")).toBe(false);
  });
});
