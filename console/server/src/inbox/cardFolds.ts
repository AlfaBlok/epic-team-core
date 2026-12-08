import type { Hono } from "hono";
import { z } from "zod";
import type { DB } from "../db.js";
import { credentialWorld, currentAuth } from "../auth/identity.js";

/**
 * E948-S307 (the owner, 8 Dec, vn_a7c107f0): a card he is not ready for folds to its title line instead of being
 * snoozed, and stays folded until he opens it again, on his phone and his laptop alike. Every card opens unfolded.
 *
 *   [ card, open ]  ── Collapse ──▶  [ About · kind · age · title   Expand ]  ── Expand ──▶  [ card, open ]
 *
 * A fold is how he looks at a card, never a decision about it: the card still counts and sorts where it did. So it lives
 * here, beside the other per-card marks of his screen (review_seen, chat_seen), keyed by the card's slot in the inbox
 * (`review:<id>`, `ask:<id>`, the same id as its `data-inbox-card`), one set per world. Only folded cards are rows.
 */
export function migrateCardFolds(db: DB): void {
  db.exec(`CREATE TABLE IF NOT EXISTS card_folds (
    tenant_id TEXT NOT NULL,
    slot TEXT NOT NULL,
    folded_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, slot)
  )`);
}

const SLOT = /^[a-z][a-z-]*:\S{1,400}$/;
const foldIn = z.object({ slot: z.string().regex(SLOT), folded: z.boolean() });

/** a persona's run (its run header or a persona seat token) never folds the owner's cards. */
function personaCall(runHeader: string | undefined): boolean {
  if (runHeader?.trim()) return true;
  const i = currentAuth()?.identity;
  return !!(i && i.kind === "token" && i.personaId);
}

export function mountCardFolds(api: Hono, db: DB, now: () => number = Date.now): void {
  migrateCardFolds(db);
  const world = () => credentialWorld() ?? "home";
  api.get("/card-folds", (c) => {
    const rows = db.prepare("SELECT slot, folded_at FROM card_folds WHERE tenant_id = ? ORDER BY folded_at").all(world()) as { slot: string; folded_at: string }[];
    return c.json({ folded: rows.map((r) => ({ slot: r.slot, at: r.folded_at })) });
  });
  api.post("/card-folds", async (c) => {
    if (personaCall(c.req.header("x-console-run") || c.req.header("x-run-id")))
      return c.json({ error: { code: "owner_only", message: "only the inbox's own login folds a card" } }, 403);
    const p = foldIn.safeParse(await c.req.json().catch(() => undefined));
    if (!p.success) return c.json({ error: { code: "validation_error", message: 'body is {"slot":"review:<id>","folded":true}' } }, 400);
    const at = new Date(now()).toISOString();
    if (p.data.folded) db.prepare("INSERT INTO card_folds (tenant_id, slot, folded_at) VALUES (?, ?, ?) ON CONFLICT(tenant_id, slot) DO UPDATE SET folded_at = excluded.folded_at").run(world(), p.data.slot, at);
    else db.prepare("DELETE FROM card_folds WHERE tenant_id = ? AND slot = ?").run(world(), p.data.slot);
    return c.json({ slot: p.data.slot, folded: p.data.folded, at });
  });
}
