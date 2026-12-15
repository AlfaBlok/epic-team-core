import { useEffect, type RefObject } from "react";
import { api } from "@/api";

/**
 * (the owner, 7 Dec ~00:45Z, his phone card read "54 min in inbox": "This now shows and it says that it's been
 * one hour in the inbox. It's not true, man."): a review card's age counts from when he first saw it. Until his browser
 * shows the card it reads "new"; the first time it is on his screen the console keeps that moment (POST
 * /api/review-items/seen, only his own login counts) and from then on it reads "3 min in inbox", "2 h in inbox".
 */
export interface Seeable {
  id: string;
  seenAt?: string;
  unseen?: boolean;
  inboxAt?: string;
  inboxSince?: string;
  createdAt?: string;
}

/** what a review card's age shows: `fresh` = "new" (not seen yet), else the time it counts from. */
export function reviewAge(i: Seeable): { since?: string; fresh: boolean } {
  if (i.unseen) return { fresh: true };
  return { since: i.seenAt ?? i.inboxAt ?? i.inboxSince ?? i.createdAt, fresh: false };
}

/**
 * (the owner 15 Dec, vn_6d4ca1f6: "I put most recent, and I don't think it's actually sorting by most recent"):
 * the time a review card ranks by under Most recent and Longest standing is the very age it shows, so the ages read in
 * order down the list. A "new" card (not seen yet) is the newest of all, among themselves by when they reached the inbox.
 */
const NEW_AHEAD = 1e14;
export function shownAgeAt(i: Seeable): number | undefined {
  const a = reviewAge(i);
  const at = (v?: string) => (v ? Date.parse(v) : NaN);
  if (a.fresh) {
    const t = at(i.inboxAt ?? i.inboxSince ?? i.createdAt);
    return NEW_AHEAD + (Number.isNaN(t) ? 0 : t);
  }
  const t = at(a.since);
  return Number.isNaN(t) ? undefined : t;
}

const queued = new Set<string>();
const sent = new Set<string>();
let timer: ReturnType<typeof setTimeout> | undefined;
function flush() {
  timer = undefined;
  const ids = [...queued];
  queued.clear();
  if (!ids.length) return;
  // a failed mark is tried again the next time the card is on his screen
  api.markReviewSeen(ids).catch(() => ids.forEach((id) => sent.delete(id)));
}
function mark(id: string) {
  if (sent.has(id)) return;
  sent.add(id);
  queued.add(id);
  timer ??= setTimeout(flush, 800);
}

/** marks card `id` seen once its age is on his screen (half of it in view); nothing when `id` is undefined. */
export function useMarkSeen(ref: RefObject<Element | null>, id: string | undefined) {
  useEffect(() => {
    const el = ref.current;
    if (!id || !el) return;
    if (typeof IntersectionObserver === "undefined") return mark(id);
    const io = new IntersectionObserver(
      (es) => {
        if (es.some((e) => e.isIntersecting && document.visibilityState === "visible")) {
          mark(id);
          io.disconnect();
        }
      },
      { threshold: 0.5 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ref, id]);
}
