import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDb, type DB } from "../src/db.js";
import { createStore } from "../src/store.js";
import { homeRepo } from "../src/identity.js";

/**
 * His note e-b2cd17 on the call map ("we just had these two types of agent ... everything else we kind of dynamically
 * inject"): the Call on a campaign page runs on the Objective manager preset, in English or Spanish, never the Team desk
 * preset; the campaign's objective context and its chapters reach the call at its start, as on the objective page's call.
 */
let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "console-campaign-preset-"));
  const repos = path.join(dir, "repos");
  const home = path.join(repos, homeRepo());
  fs.mkdirSync(path.join(home, "docs", "totems"), { recursive: true });
  fs.writeFileSync(
    path.join(home, "docs", "pursuits.json"),
    JSON.stringify({ pursuits: [{ id: "acme-testers", name: "Acme: Get 5 testers", greenWhen: "5 testers use it", watch: [{ repo: "acme-campaign", paths: ["docs/spines/launch.md"] }] }] }),
  );
  fs.writeFileSync(
    path.join(home, "docs", "totems", "acme.json"),
    JSON.stringify({ product: "acme", name: "Acme", objectives: ["acme-testers"], wheel: { tabs: [{ label: "Key results", holds: "The key results." }, { label: "Audience", holds: "Who the testers are." }] } }),
  );
  const camp = path.join(repos, "acme-campaign", "docs", "spines");
  fs.mkdirSync(camp, { recursive: true });
  fs.writeFileSync(path.join(camp, "launch.md"), "# Launch\n## Current State\nStatus: active\nNext action: post the tester call\n");
  for (const r of [home, path.join(repos, "acme-campaign")]) fs.mkdirSync(path.join(r, ".git"), { recursive: true });
  const db: DB = openDb(path.join(dir, "console.db"));
  const links: { door: string; lang?: string }[] = [];
  const door = (name: string, agentId: string) => ({ link: async (lang?: string) => (links.push({ door: name, lang }), { agentId: lang === "es" ? `${agentId}_es` : agentId, signedUrl: `wss://example.invalid/${agentId}` }) });
  const app = createApp(db, {
    read: { reposRoot: repos, seatsFile: path.join(dir, "seats.json"), listThreads: async () => [] },
    voice: { eleven: door("desk", "ag_desk") as any, campaignEleven: door("objective", "ag_objective") as any },
  });
  const m = createStore(db).createMilestone({ title: "Tester launch", repo: "acme-campaign", path: "docs/spines/launch.md", owner: "Sam", paused: false });
  const req = async (method: string, url: string, body?: unknown) => {
    const res = await app.request(url, { method, headers: { "sec-fetch-site": "same-origin", ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, json: text.startsWith("{") ? JSON.parse(text) : undefined };
  };
  cleanup = () => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { req, m, links };
}

describe("a campaign page's call runs on the Objective manager preset", () => {
  it("takes the Objective manager's door in English and Spanish, never the Team desk's, with the objective's chapters", async () => {
    const t = setup();
    const en = await t.req("POST", `/api/milestones/${t.m.id}/voice/calls`, {});
    expect(en.status).toBe(201);
    expect(en.json.agentId).toBe("ag_objective");
    // the objective's context and its chapters, sent at the call's start
    expect(en.json.instructions).toContain("Acme: Get 5 testers");
    expect(en.json.instructions).toContain("This objective's chapters (2, Acme's");
    expect(en.json.instructions).toContain("- Audience: Who the testers are.");
    await t.req("POST", `/api/milestones/${t.m.id}/voice/calls/${en.json.call.id}/end`, { reason: "hangup" });
    const es = await t.req("POST", `/api/milestones/${t.m.id}/voice/calls`, { lang: "es" });
    expect(es.status).toBe(201);
    expect(es.json.agentId).toBe("ag_objective_es");
    expect(t.links.every((l) => l.door === "objective")).toBe(true);
    expect(t.links.at(-1)?.lang).toBe("es");
  });
});
