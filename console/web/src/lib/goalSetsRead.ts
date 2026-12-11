import { api } from "@/api";
import type { ScorecardsBody } from "@/api/pursuit-types";

/**
 * the one objectives read every screen opens (the sidebar, the inbox's goal filter, Home, a goal's page). A workspace
 * this console keeps no objectives list for (a new customer workspace with no repo of its own yet: 403 world_scope) has
 * none: an empty list, so the sidebar lists its goals (Get set up), never "Objectives did not load" (every fresh
 * workspace showed it). Any other failure stays an error with its Retry. Every reader of the shared "sb:scorecards"
 * key passes this fetcher: the first to open the key decides what every other reader gets.
 */
export const noObjectivesHere = (e: unknown) => (e as { status?: number } | undefined)?.status === 403 && (e as { code?: string }).code === "world_scope";
export const listGoalSets = (opts?: { lite?: boolean }): Promise<ScorecardsBody> =>
  api.listScorecards(opts).catch((e: unknown) => {
    if (noObjectivesHere(e)) return { nodes: [], spineInfo: {}, retired: [] } as ScorecardsBody;
    throw e;
  });

/**
 * (the owner's yes 11 Dec, "a lighter inbox page"): the sidebar and the Inbox's goal filter read the lite
 * objectives (names, order, rings, spines, where a card belongs), about 75 KB gzipped instead of 330 KB; a goal's own
 * pages read the whole answer (`sb:scorecards`).
 */
export const GOAL_SETS_LITE_KEY = "sb:scorecards-lite";
export const listGoalSetsLite = (): Promise<ScorecardsBody> => listGoalSets({ lite: true });
