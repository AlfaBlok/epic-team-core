/**
 * E948-S324 (his words on his other desk, 15 Dec 2026: "we need a button to close as Stale something that
 * no longer even relevant it is like a park with a sign that says Stale so new button stale"): Stale sits beside Park on
 * every inbox card. Park hides a card for a month and brings it back; Stale closes it for good as no longer relevant.
 * Nothing is done and nobody is woken; the card's line in its spine carries these words.
 */
export const STALE_LABEL = "Stale";
export const STALE_ANSWER = "stale: no longer relevant";
/** what a Stale press writes: the words, then his own when he wrote or said some in the note box. */
export const staleWords = (note?: string | null): string => (note?.trim() ? `${STALE_ANSWER}. ${note.trim()}` : STALE_ANSWER);
