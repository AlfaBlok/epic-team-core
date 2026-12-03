import type { Hono } from "hono";
import type { DB } from "../db.js";
import { DEFAULT_TENANT } from "../db.js";
import { currentAuth, runWithAuth, type AuthContext } from "../auth/identity.js";
import { parseCompact, type CompactFile } from "./compactGroups.js";

/**
 * E948-S246 every inbox of his compacted, not only the home world's (the owner's note, 3 Dec: "The inbox
 * compaction, um, is that live on the social product as well? I have a gigantic inbox there."). The one pass
 * (scripts/inbox_compact.py, every six hours, E948-S248) runs for each world with the same rule. The home world's record stays in its
 * own repo (docs/inbox/compact.json); every other world's record is kept here, per workspace (`inbox_compact`), written
 * only through this console: the pass never writes another world's repo.
 *
 *   GET /api/inbox/compact/worlds          every world the pass compacts (id, name, skin)
 *   GET /api/inbox/compact/worlds/:world   that world's open cards (unmerged), its objectives and its last record
 *   PUT /api/inbox/compact/worlds/:world   that world's new record (the home world's is its repo file: 409)
 *
 * Only the platform calls these (the home world's own trust on the console host, or the owner's own home-world login);
 * routeScope keeps every other world out (deny by default), and the handler refuses a home-world agent token too.
 * The cards are read inside the world (its scope), the same list its inbox shows, so a world only ever compacts its own.
 */
export interface CompactWorldsStore {
  get(world: string): CompactFile | undefined;
  raw(world: string): { record: unknown; at: string } | undefined;
  put(world: string, record: unknown, at?: string): void;
}

export function ensureCompactTable(db: DB): void {
  db.exec("CREATE TABLE IF NOT EXISTS inbox_compact (world TEXT PRIMARY KEY, record TEXT NOT NULL, at TEXT NOT NULL)");
}

export function compactWorldsStore(db: DB): CompactWorldsStore {
  ensureCompactTable(db);
  const memo = new Map<string, { at: string; parsed: CompactFile | undefined }>();
  const row = (world: string) => db.prepare("SELECT record, at FROM inbox_compact WHERE world = ?").get(world) as { record: string; at: string } | undefined;
  return {
    get(world) {
      const r = row(world);
      if (!r) return undefined;
      const hit = memo.get(world);
      if (hit && hit.at === r.at) return hit.parsed;
      const parsed = parseCompact(r.record);
      memo.set(world, { at: r.at, parsed });
      return parsed;
    },
    raw(world) {
      const r = row(world);
      if (!r) return undefined;
      try {
        return { record: JSON.parse(r.record), at: r.at };
      } catch {
        return undefined;
      }
    },
    put(world, record, at = new Date().toISOString()) {
      db.prepare("INSERT INTO inbox_compact (world, record, at) VALUES (?, ?, ?) ON CONFLICT(world) DO UPDATE SET record = excluded.record, at = excluded.at").run(world, JSON.stringify(record), at);
      memo.delete(world);
    },
  };
}

export interface CompactWorldsDeps {
  db: DB;
  store: CompactWorldsStore;
  /** a world's open review cards, every one (unmerged), read inside that world */
  cards: () => Promise<unknown[]>;
  /** a world's objectives as its own inbox reads them (docs/pursuits.json entries with their `epics`) */
  objectives: (world: string) => Promise<unknown[]>;
}

/** the platform: the console host's own trust (legacy, the home world) or the owner's own home-world login; never a token. */
function platformCaller(): boolean {
  const ctx = currentAuth();
  if (!ctx || ctx.mode === "off") return true;
  const i = ctx.identity;
  if (i.kind === "legacy") return i.tenant === DEFAULT_TENANT;
  if (i.kind === "session") return i.tenant === DEFAULT_TENANT && i.role === "owner" && !i.door && !i.plain;
  return false;
}

const WORLD = /^[A-Za-z0-9_.-]{1,120}$/;

export function mountCompactWorlds(api: Hono, d: CompactWorldsDeps) {
  const refuse = () => ({ error: { code: "platform_only", message: "only the platform's compaction pass reads or writes another world's inbox record" } });
  const worldRow = (w: string) => (WORLD.test(w) ? (d.db.prepare("SELECT id, name, skin FROM tenants WHERE id = ?").get(w) as { id: string; name: string; skin: string } | undefined) : undefined);
  const inWorld = <T>(w: string, fn: () => Promise<T>): Promise<T> => {
    const mode = currentAuth()?.mode ?? "off";
    const ctx: AuthContext = { mode, identity: { kind: "legacy", tenant: w, peer: "inbox-compact" }, scope: w, via: "gateway" };
    return runWithAuth(ctx, fn);
  };

  api.get("/inbox/compact/worlds", (c) => {
    if (!platformCaller()) return c.json(refuse(), 403);
    const rows = d.db.prepare("SELECT id, name, skin, plan FROM tenants WHERE COALESCE(paused, 0) = 0 ORDER BY created_at, id").all() as { id: string; name: string; skin: string; plan: string }[];
    return c.json({ home: DEFAULT_TENANT, worlds: rows.map((r) => ({ ...r, record: r.id === DEFAULT_TENANT ? "repo" : "console" })) });
  });

  api.get("/inbox/compact/worlds/:world", async (c) => {
    if (!platformCaller()) return c.json(refuse(), 403);
    const w = worldRow(c.req.param("world"));
    if (!w) return c.json({ error: { code: "not_found", message: "no such world" } }, 404);
    const [cards, objectives] = await inWorld(w.id, async () => [await d.cards(), await d.objectives(w.id)] as const);
    return c.json({ world: w.id, name: w.name, skin: w.skin, cards, objectives, record: w.id === DEFAULT_TENANT ? null : (d.store.raw(w.id)?.record ?? null) });
  });

  api.put("/inbox/compact/worlds/:world", async (c) => {
    if (!platformCaller()) return c.json(refuse(), 403);
    const w = worldRow(c.req.param("world"));
    if (!w) return c.json({ error: { code: "not_found", message: "no such world" } }, 404);
    if (w.id === DEFAULT_TENANT) return c.json({ error: { code: "home_repo", message: `${DEFAULT_TENANT}'s record is its repo's docs/inbox/compact.json (the pass commits it there)` } }, 409);
    const body = (await c.req.json().catch(() => undefined)) as Record<string, unknown> | undefined;
    if (!body || typeof body !== "object" || !parseCompact(JSON.stringify(body))) return c.json({ error: { code: "validation_error", message: "send the record: {at, fingerprint, groups: [...]}" } }, 400);
    d.store.put(w.id, body, typeof body.at === "string" ? body.at : undefined);
    return c.json({ ok: true, world: w.id, groups: (body.groups as unknown[]).length });
  });
}
