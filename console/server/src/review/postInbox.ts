import type { DB } from "../db.js";
import { DEFAULT_TENANT } from "../db.js";
import { parsePairs } from "../voice/cross.js";

/**
 * The owner's words: "the team inbox is not about posts". Post and reply approvals never reach a team-skinned inbox. A
 * world paired with a social-skinned world (the desk pair, CONSOLE_DESK_PAIRS, default the home world with the social
 * world) lists no held posts; its pair, the social world, lists them beside its own. A world with no social pair (a
 * one-team console, a customer's team world alone) keeps its posts, else they would reach no inbox at all.
 */
export function postInbox(db: DB, pairs: string | undefined = process.env.CONSOLE_DESK_PAIRS) {
  const skinOf = (w: string) => (db.prepare("SELECT skin FROM tenants WHERE id = ? AND paused = 0").get(w) as { skin?: string } | undefined)?.skin;
  const pair = (w: string) => parsePairs(pairs).get(w);
  const id = (w: string | undefined) => w || DEFAULT_TENANT;
  return {
    /** whether held posts are cards on this world's inbox. */
    postsHere(world: string | undefined): boolean {
      const w = id(world);
      if (skinOf(w) === "social") return true;
      const p = pair(w);
      return !(p && skinOf(p) === "social");
    },
    /** the other worlds whose held posts this (social) world's inbox lists. */
    postsFrom(world: string | undefined): string[] {
      const w = id(world);
      if (skinOf(w) !== "social") return [];
      const p = pair(w);
      return p && skinOf(p) && skinOf(p) !== "social" ? [p] : [];
    },
  };
}
