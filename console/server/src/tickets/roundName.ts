import { anthropicJson } from "../textModel.js";

/**
 * E948-S309 (the owner, 8 Dec: his Honor upgrade round showed in Urgent as "Alternatives to the POCO X8 Pro Max"): a
 * ticket's later round is named by his newest request on it, never by the first round's title. When a round starts the
 * queue keeps his words that started it (ticketQueue.ts `round_words`); this pass names each such round once, in a few
 * plain words, and the queue shows that name (its grey in-progress line in Urgent) until the row itself is retitled.
 * The name is saved with the ticket table into the repo (data/tickets/tickets.db), never only in the console.
 */

export type RoundNamer = (x: { title: string; words: string }) => Promise<string | undefined>;

export const ROUND_NAME_SYSTEM =
  "You name a ticket's new round. You get its current title (often an older request) and the owner's newest words on it. " +
  "Give two parts. topic: the general thing he is after, steady across rounds, like an objective, 2 to 5 plain words in sentence case " +
  "(e.g. 'Getting a new phone'). request: what he asks for NOW in his newest words, specific, 3 to 9 plain words, lower case start " +
  "(e.g. 'upgrade from the Honor at Unieuro'). Never name an older question he has moved on from. No quotes, codes or ending stop. " +
  "If his newest words only correct a word or add a detail, name the request they belong to.";

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["topic", "request"],
  properties: { topic: { type: "string" }, request: { type: "string" } },
};

/** the round's name: its general topic, then his newest request (his words 8 Dec ~18:30Z: "the topic is more general ... the request is maybe more specific"). */
export const roundNameOf = (topic: string | undefined, request: string | undefined): string | undefined => {
  const t = cleanRoundName(topic);
  const r = (request ?? "").replace(/\s+/g, " ").trim().replace(/^["'“‘]+|["'”’.]+$/g, "").trim();
  if (!t) return cleanRoundName(r);
  return cleanRoundName(r ? `${t}: ${r.charAt(0).toLowerCase()}${r.slice(1)}` : t);
};

/** Claude Haiku on the console's credit key: one short name per round, its topic and his newest request. */
export function anthropicRoundNamer(key: () => Promise<string | undefined>, f: typeof fetch = fetch, onCost?: (usd: number) => void): RoundNamer {
  return async ({ title, words }) => {
    const { value, costUsd } = await anthropicJson<{ topic: string; request: string }>(key, f, {
      system: ROUND_NAME_SYSTEM,
      user: `Current title: ${title.slice(0, 400)}\n\nHis newest words (oldest first):\n${words.slice(0, 2500)}`,
      schema: SCHEMA,
      maxTokens: 400,
      timeoutMs: 30_000,
    });
    onCost?.(costUsd);
    return roundNameOf(value.topic, value.request);
  };
}

/** a name fit for his card: one line, no quotes or end stop, sentence case, at most 90 characters. */
export function cleanRoundName(s: string | undefined): string | undefined {
  const t = (s ?? "").replace(/\s+/g, " ").trim().replace(/^["'“‘]+|["'”’.]+$/g, "").trim();
  if (!t) return undefined;
  const n = t.charAt(0).toUpperCase() + t.slice(1);
  return n.length > 110 ? `${n.slice(0, 107).trimEnd()}…` : n;
}

/** one naming pass: every open ticket whose round has his words and no name yet; a failed name is tried on the next pass. */
export async function nameRounds(
  queue: { unnamedRounds: (limit?: number) => { key: string; title: string; words: string }[]; setRoundName: (key: string, name: string) => boolean },
  namer: RoundNamer,
): Promise<number> {
  let n = 0;
  for (const r of queue.unnamedRounds(10)) {
    try {
      const name = cleanRoundName(await namer({ title: r.title, words: r.words }));
      if (name && queue.setRoundName(r.key, name)) n++;
    } catch (e) {
      console.error("round names:", r.key, e instanceof Error ? e.message : e);
    }
  }
  return n;
}
