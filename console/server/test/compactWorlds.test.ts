import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { currentAuth, runWithAuth, type AuthContext } from "../src/auth/identity.js";
import { isTenantSafe } from "../src/auth/routeScope.js";
import { ensureAuth } from "../src/auth/schema.js";
import { DEFAULT_TENANT, openDb, type DB } from "../src/db.js";
import { worldCompact } from "../src/inbox/compactGroups.js";
import { compactWorldsStore, mountCompactWorlds } from "../src/inbox/compactWorlds.js";

// E948-S246 (the owner's note, 3 Dec: "is that live on the social product as well? I have a gigantic inbox there"): the one
// compaction pass runs for every world; another world's record is the console's per workspace, read only in that world.
const record = (topic: string) => ({
  at: "2026-12-03T14:00:00Z",
  fingerprint: "f",
  groups: [
    {
      id: topic,
      topic,
      members: [{ id: "a" }, { id: "b" }],
      card: { id: `cg~${topic}`, title: `2 finished pieces on ${topic}, one read.`, delivered: [], evidence: { url: "http://x/", label: "Read" } },
    },
  ],
});

describe("compact worlds", () => {
  let cleanup: (() => void) | undefined;
  afterEach(() => {
    cleanup?.();
    cleanup = undefined;
  });
  const setup = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "console-e48s246-"));
    const db: DB = openDb(path.join(dir, "console.db"));
    ensureAuth(db);
    cleanup = () => {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    };
    db.prepare("INSERT INTO tenants (id, name, skin, plan, created_at) VALUES ('social', 'Social', 'social', 'internal', '2026-01-02')").run();
    const store = compactWorldsStore(db);
    const seen: { cards?: string; objectives?: string } = {};
    const api = new Hono();
    mountCompactWorlds(api, {
      db,
      store,
      cards: async () => {
        seen.cards = currentAuth()?.scope;
        return [{ id: "a", scope: currentAuth()?.scope }];
      },
      objectives: async (w) => {
        seen.objectives = w;
        return [{ id: "o" }];
      },
    });
    const app = new Hono().route("/api", api);
    return { db, store, app, seen, dir };
  };
  const as = (identity: AuthContext["identity"], fn: () => Promise<Response>) => runWithAuth({ mode: "on", identity, scope: "tenant" in identity ? identity.tenant : undefined }, fn);
  const home = { kind: "legacy" as const, tenant: DEFAULT_TENANT, peer: "100.1.1.1" };

  it("reads a world's cards inside that world and keeps its record per workspace", async () => {
    const { app, store, seen } = setup();
    const r = await as(home, async () => app.request("/api/inbox/compact/worlds/social"));
    expect(r.status).toBe(200);
    const body = (await r.json()) as { cards: { scope: string }[]; objectives: unknown[]; record: unknown };
    expect(seen.cards).toBe("social");
    expect(seen.objectives).toBe("social");
    expect(body.cards[0].scope).toBe("social");
    expect(body.record).toBeNull();
    const put = await as(home, async () => app.request("/api/inbox/compact/worlds/social", { method: "PUT", body: JSON.stringify(record("Memo testers")), headers: { "content-type": "application/json" } }));
    expect(put.status).toBe(200);
    expect(store.get("social")?.groups[0].card?.id).toBe("cg~Memo testers");
    const again = (await (await as(home, async () => app.request("/api/inbox/compact/worlds/social"))).json()) as { record: { fingerprint: string } };
    expect(again.record.fingerprint).toBe("f");
  });

  it("lists every world, the home world's record being its repo", async () => {
    const { app } = setup();
    const r = (await (await as(home, async () => app.request("/api/inbox/compact/worlds"))).json()) as { worlds: { id: string; record: string }[] };
    expect(r.worlds.find((w) => w.id === "social")?.record).toBe("console");
  });

  it("refuses the home world's record (its repo file) and a broken record", async () => {
    const { app } = setup();
    if (DEFAULT_TENANT && DEFAULT_TENANT !== "social") {
      const h = await as(home, async () => app.request(`/api/inbox/compact/worlds/${DEFAULT_TENANT}`, { method: "PUT", body: JSON.stringify(record("x")) }));
      expect([404, 409]).toContain(h.status); // 404 when the test db has no home tenant row
    }
    const bad = await as(home, async () => app.request("/api/inbox/compact/worlds/social", { method: "PUT", body: JSON.stringify({ groups: "no" }) }));
    expect(bad.status).toBe(400);
    const none = await as(home, async () => app.request("/api/inbox/compact/worlds/nowhere"));
    expect(none.status).toBe(404);
  });

  it("only the platform: another world's token or login and a home-world agent token are refused", async () => {
    const { app } = setup();
    const social = await as({ kind: "token", tenant: "social", tokenId: "t", label: "x" }, async () => app.request("/api/inbox/compact/worlds/social"));
    expect(social.status).toBe(403);
    const homeToken = await as({ kind: "token", tenant: DEFAULT_TENANT, tokenId: "t", label: "x" }, async () => app.request("/api/inbox/compact/worlds"));
    expect(homeToken.status).toBe(403);
    const member = await as({ kind: "session", tenant: "social", userId: "u", email: "e", name: "n", role: "owner" }, async () => app.request("/api/inbox/compact/worlds/social", { method: "PUT", body: JSON.stringify(record("x")) }));
    expect(member.status).toBe(403);
    // and the gate keeps every non-home world off these routes (deny by default)
    expect(isTenantSafe("GET", "/api/inbox/compact/worlds/social")).toBe(false);
    expect(isTenantSafe("PUT", "/api/inbox/compact/worlds/social")).toBe(false);
  });

  it("a world's inbox reads its own record, never the home world's repo file", async () => {
    const { store, dir } = setup();
    store.put("social", record("Memo testers"));
    const repo = path.join(dir, "repo");
    fs.mkdirSync(path.join(repo, "docs/inbox"), { recursive: true });
    fs.writeFileSync(path.join(repo, "docs/inbox/compact.json"), JSON.stringify(record("House")));
    const ms = [{ repo: "repo" }] as never;
    const social = worldCompact({ tenant: "social", listMilestones: () => ms }, dir, (w) => store.get(w));
    expect(social?.groups[0].topic).toBe("Memo testers");
    const other = worldCompact({ tenant: "nobody", listMilestones: () => ms }, dir, (w) => store.get(w));
    expect(other).toBeUndefined();
  });
});
