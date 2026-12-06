/**
 * The owner's note on a card, 6 Dec 01:55Z: "I want a button to signal bad question. I don't get this card".
 *
 * One "Bad question" button on every card and ask in his inbox. One press:
 *  - takes the card off his inbox, written as his own press: a review row is sent back to its owner
 *    (`active (…relaunched by <owner> <date>: bad question …)`), an ask line becomes his
 *    `[feedback <code> <date> @<owner>] … — feedback: bad question …` (the existing "changes wanted" line, so the row it
 *    names reopens);
 *  - wakes its owner with the card's text, his press and his reason when he gave one;
 *  - is counted per team per week on the asks log (`docs/asks/log.jsonl`, one `bad` event).
 * It never counts as an answer: the row goes back to its owner to rewrite or drop, never closed as done.
 */
export const BAD_QUESTION = "bad question";
export const BAD_QUESTION_LABEL = "Bad question";

/** his words start with the button's words (the console writes them first; a reason may follow). */
export const isBadQuestion = (text: string | null | undefined): boolean => (text ?? "").trim().toLowerCase().startsWith(BAD_QUESTION);

/** what the press writes: the button's words, what the owner must do, then his reason when he gave one. */
export const badQuestionWords = (reason?: string | null): string =>
  `${BAD_QUESTION}: rewrite this card or drop it${reason?.trim() ? `. His words: ${reason.trim()}` : ""}`;

/** the brief the card's owner is woken with. */
export function badQuestionBrief(c: { by: string; ref: string; title: string; text?: string; path?: string; sha?: string; reason?: string }): string {
  return [
    `${c.by} pressed Bad question on ${c.ref}'s card ("${c.title}")${c.path ? ` in ${c.path}` : ""}${c.sha ? ` (commit ${c.sha})` : ""}.`,
    c.text ? `The card said: ${c.text}` : "",
    c.reason?.trim() ? `His words: ${c.reason.trim()}` : "He gave no reason: the card did not make sense to him.",
    `It is not an answer and the row is not done. Rewrite the card so he can judge it in seconds (what was made, the link, one plain question), or drop it with a Decisions line; never send him the same card again.`,
  ]
    .filter(Boolean)
    .join("\n");
}
