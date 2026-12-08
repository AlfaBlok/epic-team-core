import { forwardRef, type HTMLAttributes, type MouseEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { CardAge } from "@/components/common";
import { FoldChevron } from "@/components/foldChevron";
import { CardSlotContext, setCardFolded, useCardFolded, useCardSlot } from "@/lib/cardFolds";

/**
 * E948-S60 iteration 2 (the owner 2026-11-12 19:39Z, WhatsApp ^e-8f980e: "Why are the cards so different every time?"): the one
 * card shell every card type renders through, in both skins (L-2: one quiet family, the same frame for every kind).
 *
 *   ┌ CardShell ─ rounded-xl, border, bg-card, p-4 ────────────────────┐
 *   │ About: <topic>          (E948-S172: first, what the card is about) │
 *   │ CardMeta:  <Kind word>  <age>  project · tags          [right]   │
 *   │ title (CARD_TITLE)                                               │
 *   │ body · the card's own buttons                                    │
 *   │ FeedbackBlock (the same box, the same Send)  ← always last       │
 *   └──────────────────────────────────────────────────────────────────┘
 *
 * cardInventory.test.tsx renders every card type and fails when one has no shell, no meta line with a kind word first, or an
 * ending other than the one feedback block.
 */

/** the frame: the same on every card. */
export const CARD_FRAME = "grid min-w-0 grid-cols-1 rounded-xl border bg-card p-4 text-card-foreground [overflow-wrap:anywhere]";
/**
 * the card's title line: the same size and weight on every card. `card-fold-title` keeps it on a folded card (index.css).
 */
export const CARD_FOLD_TITLE = "card-fold-title";
export const CARD_TITLE = `mt-1.5 text-[15px] font-medium leading-snug text-foreground ${CARD_FOLD_TITLE}`;
/** the meta line's classes (WaitingCard keeps its own element, with these). */
export const CARD_META = "flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground";

export const CardShell = forwardRef<HTMLElement, HTMLAttributes<HTMLElement> & { as?: "div" | "article" | "section"; kind: string }>(
  ({ as: El = "div", kind, className, children, ...rest }, ref) => (
    <El ref={ref as never} className={cn(CARD_FRAME, className)} data-card-shell={kind} {...rest}>
      {children}
    </El>
  ),
);
CardShell.displayName = "CardShell";

/**
 * E948-S307 (vn_a7c107f0): the card's place in the inbox (`slot`, its `data-inbox-card`) for its Collapse / Expand. Folded,
 * the card shows only its About line, its meta line and its title line (index.css `[data-card-folded]`); it still counts
 * and sorts where it did, as nothing that lists or counts cards reads the fold.
 */
export function FoldScope({ slot, children }: { slot: string; children: ReactNode }) {
  const folded = useCardFolded(slot);
  return (
    <div className="contents" data-card-slot={slot} data-card-folded={folded ? "" : undefined}>
      <CardSlotContext.Provider value={slot}>{children}</CardSlotContext.Provider>
    </div>
  );
}

/**
 * the card's top line's last control: Collapse on an open card, Expand on a folded one (only inside a FoldScope).
 * E948-S307 round 2 (the owner 8 Dec, vn_7b0b506a: "Why is it not on the top line? Put it on the top line"): it sits flush
 * at the right end of the About line, the card's first line; a card with no About line keeps it at the end of its meta line.
 */
function FoldToggle({ slot, after }: { slot: string; /** a right-hand control already took the line's far side */ after?: boolean }) {
  const folded = useCardFolded(slot);
  return (
    <button
      type="button"
      className={cn("-my-1 -mr-2 inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground", !after && "ml-auto")}
      aria-expanded={!folded}
      onClick={() => void setCardFolded(slot, !folded)}
      data-testid="card-fold"
      data-folded={folded ? "1" : "0"}
    >
      <FoldChevron open={!folded} />
      {/* on a phone the chevron alone, so the meta line keeps its words (Urgent, the project) whole */}
      <span className="max-sm:sr-only">{folded ? "Expand" : "Collapse"}</span>
    </button>
  );
}

/**
 * E948-S308 (the owner 8 Dec 17:48Z, att_54fc91024644: "the entire top line If I click it it expands or collapses"): a
 * click or tap anywhere on the card's top line folds or opens it, the same as its Collapse / Expand control. A link,
 * button or field on that line keeps its own click, and a drag that selects text folds nothing. The control stays the
 * line's one keyboard and screen reader toggle (aria-expanded), so the band adds no second focus stop.
 */
const OWN_CLICK = "a, button, input, select, textarea, label, summary, [role='button'], [role='link'], [contenteditable='true']";
function foldOnBandClick(slot: string, folded: boolean) {
  return (e: MouseEvent<HTMLElement>) => {
    if (e.defaultPrevented || e.button !== 0) return;
    const hit = (e.target as Element | null)?.closest?.(OWN_CLICK);
    if (hit && e.currentTarget.contains(hit)) return;
    const sel = typeof window !== "undefined" ? window.getSelection?.() : null;
    if (sel && sel.type === "Range" && sel.toString().trim()) return;
    void setCardFolded(slot, !folded);
  };
}
const BAND = "cursor-pointer";

/**
 * E948-S172 (the owner 22 Nov, vn_106f5727: "somewhere there that says what's the topic, what is this related to"): the
 * card's first line, `About: <topic>`, above the line that names the project. Every card passes its topic to CardMeta.
 */
export function AboutLine({ about, className, slot }: { about?: string | null; className?: string; /** the fold's slot: its toggle ends this line */ slot?: string | null }) {
  if (!about?.trim()) return null;
  const line = (
    <p className={cn("text-sm leading-snug text-foreground", slot ? "min-w-0 flex-1" : "mb-1", className)} data-card-about="" data-testid="card-about">
      <span className="text-muted-foreground">About: </span>
      <span className="font-medium">{about.trim()}</span>
    </p>
  );
  if (!slot) return line;
  return <FoldBand slot={slot}>{line}</FoldBand>;
}

// the card's top line: About on the left, Collapse / Expand flush at its right end (polish.css keeps it on a folded card);
// the whole line toggles the fold (E948-S308)
function FoldBand({ slot, children }: { slot: string; children: ReactNode }) {
  const folded = useCardFolded(slot);
  return (
    <div className={cn("mb-1 flex min-w-0 items-start gap-2", BAND)} data-card-top="" data-fold-band="" onClick={foldOnBandClick(slot, folded)}>
      {children}
      <FoldToggle slot={slot} />
    </div>
  );
}

/**
 * the meta line: the kind word first, then the card's age (the same spot on every card, one component, CardAge),
 * then grey context, an optional control on the right. `since` is when it reached him (ISO or a date); `sinceWhat` words
 * its hover ("reached your inbox 17 Nov, 18:36"). A card with no time at all shows none.
 */
export function CardMeta({
  kind,
  since,
  sinceWhat = "reached your inbox",
  fresh,
  seenId,
  kindTestId,
  children,
  right,
  className,
  about,
  ...rest
}: { kind: ReactNode; since?: string | null; sinceWhat?: string; /** first sight: not seen yet, reads "new" */ fresh?: boolean; /** first sight: the review card marked seen when its age is on screen */ seenId?: string; kindTestId?: string; children?: ReactNode; right?: ReactNode; className?: string; about?: string | null } & Omit<HTMLAttributes<HTMLDivElement>, "children">) {
  const slot = useCardSlot();
  const onTop = !!slot && !!about?.trim();
  const folded = useCardFolded(slot);
  // a card with no About line: its meta line is its top line, so the whole meta line toggles the fold (E948-S308)
  const band = !!slot && !onTop;
  return (
    <>
    <AboutLine about={about} slot={slot} />
    <div
      className={cn(CARD_META, band && BAND, className)}
      data-card-meta=""
      data-fold-band={band ? "" : undefined}
      {...rest}
      onClick={band ? (e) => { rest.onClick?.(e); foldOnBandClick(slot!, folded)(e); } : rest.onClick}
    >
      <span className="font-medium text-foreground" data-card-kind-word="" data-testid={kindTestId}>
        {kind}
      </span>
      <CardAge iso={since} what={sinceWhat} fresh={fresh} seenId={seenId} />
      {children}
      {right && <span className="ml-auto flex items-center gap-2">{right}</span>}
      {slot && !onTop && <FoldToggle slot={slot} after={!!right} />}
    </div>
    </>
  );
}
