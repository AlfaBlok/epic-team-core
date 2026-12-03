/**
 * E948-S244 his inbox compacted (the owner's note e-25438b, 3 Dec: "I'm loading the context once ... I still feel like a
 * lot of the cards are related"): the cards of one topic (the server stamps `compact`, from docs/inbox/compact.json
 * that scripts/inbox_compact.py writes every six hours) sit side by side where the first of them would be, under one
 * line that links the page holding them all. Every card stays whole with its own buttons; nothing leaves a list or a count.
 */
export interface Compactable {
  id: string;
  compact?: { id: string; topic: string; page?: string; size: number };
}

/** the list with each group's cards moved up beside its first one; the rest keep their order. Pure. */
export function besideTheirTopic<T extends Compactable>(list: T[]): T[] {
  const byGroup = new Map<string, T[]>();
  for (const i of list) if (i.compact) byGroup.set(i.compact.id, [...(byGroup.get(i.compact.id) ?? []), i]);
  if (![...byGroup.values()].some((g) => g.length > 1)) return list;
  const out: T[] = [];
  const done = new Set<string>();
  for (const i of list) {
    const g = i.compact && byGroup.get(i.compact.id);
    if (!g || g.length < 2) out.push(i);
    else if (!done.has(i.compact!.id)) {
      done.add(i.compact!.id);
      out.push(...g);
    }
  }
  return out;
}

/** the line over a group in this list: on its first card only, with how many of the group this list draws. */
export function topicLineAt<T extends Compactable>(list: (T | undefined)[], n: number): { topic: string; page?: string; count: number; id: string } | undefined {
  const i = list[n];
  if (!i?.compact) return undefined;
  const gid = i.compact.id;
  if (list.slice(0, n).some((x) => x?.compact?.id === gid)) return undefined;
  const count = list.filter((x) => x?.compact?.id === gid).length;
  return count > 1 ? { topic: i.compact.topic, page: i.compact.page, count, id: gid } : undefined;
}
