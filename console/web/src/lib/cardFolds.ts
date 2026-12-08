import { createContext, useContext, useEffect, useSyncExternalStore } from "react";
import { api } from "@/api";

/**
 * E948-S307 (the owner, 8 Dec, vn_a7c107f0, on the camper decision card: when he is not ready to handle a card he wants to
 * collapse it instead of snoozing it, and it stays collapsed until he expands it, on his phone and his laptop; every card
 * starts expanded):
 *
 *   [ card, open ]  ── Collapse ──▶  [ About · kind · age · title   Expand ]  ── Expand ──▶  [ card, open ]
 *
 * One set of folded cards, by inbox slot (`review:<id>`, `ask:<id>`, the card's `data-inbox-card`), read once from the
 * console (GET /api/card-folds) and written there on each press, so a fold made on his phone is there on his laptop. A
 * copy in this browser paints folded cards folded before the read lands. A fold only changes how the card looks: the
 * lists, counts and order never read it.
 */
const CACHE_KEY = "card-folds";
let folded = new Set<string>(readCache());
let loaded = false;
let loading: Promise<void> | undefined;
/** presses made while the read was on its way: they win over what it brings back. */
let pressed = new Map<string, boolean>();
let version = 0;
const subs = new Set<() => void>();
const emit = () => {
  version++;
  subs.forEach((f) => f());
};

function readCache(): string[] {
  try {
    const v = JSON.parse(window.localStorage.getItem(CACHE_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
function writeCache() {
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify([...folded]));
  } catch {
    /* private window: the console still holds it */
  }
}

/** reads the folded cards from the console once per page (again after `resetCardFolds`). */
export function loadCardFolds(): Promise<void> {
  if (loaded) return Promise.resolve();
  loading ??= api
    .listCardFolds()
    .then((r) => {
      folded = new Set(r.folded.map((f) => f.slot));
      for (const [slot, fold] of pressed) fold ? folded.add(slot) : folded.delete(slot);
      pressed = new Map();
      loaded = true;
      writeCache();
      emit();
    })
    .catch(() => {
      /* the console did not answer: this browser's copy stands, the next page load reads again */
    })
    .finally(() => {
      loading = undefined;
    });
  return loading;
}

export const isCardFolded = (slot: string) => folded.has(slot);

/** folds or opens a card at once, then writes it; the card goes back as it was when the write fails. */
export async function setCardFolded(slot: string, fold: boolean): Promise<void> {
  const before = folded.has(slot);
  if (before === fold) return;
  const next = new Set(folded);
  if (fold) next.add(slot);
  else next.delete(slot);
  folded = next;
  if (!loaded) pressed.set(slot, fold);
  writeCache();
  emit();
  try {
    await api.setCardFold(slot, fold);
  } catch {
    const back = new Set(folded);
    if (before) back.add(slot);
    else back.delete(slot);
    folded = back;
    if (!loaded) pressed.set(slot, before);
    writeCache();
    emit();
  }
}

const subscribe = (f: () => void) => {
  subs.add(f);
  return () => subs.delete(f);
};

/** whether card `slot` is folded; undefined slot: never. */
export function useCardFolded(slot: string | undefined): boolean {
  useSyncExternalStore(subscribe, () => version);
  useEffect(() => {
    if (slot) void loadCardFolds();
  }, [slot]);
  return !!slot && folded.has(slot);
}

/** tests: forget every fold and read the console again. */
export function resetCardFolds(slots: string[] = []) {
  folded = new Set(slots);
  pressed = new Map();
  loaded = false;
  loading = undefined;
  writeCache();
  emit();
}

/** the inbox slot of the card being drawn (FoldScope gives it), so its meta line can carry Collapse / Expand. */
export const CardSlotContext = createContext<string | undefined>(undefined);
export const useCardSlot = () => useContext(CardSlotContext);
