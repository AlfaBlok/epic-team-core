import { useEffect } from "react";
import { useBlocked, useReviewCards, useStatusBatch } from "@/lib/inbox";
import { useProject } from "@/lib/project";
import { goalLabels, goalsOf, inWindow, keepGoals, showAllGoals, showAllTimes, tapGoal, tapWindow, useGoalIndex, useShownGoals, useWindow, WINDOWS } from "@/lib/goalFilter";
import { cn } from "@/lib/utils";

/**
 * (the owner 26 Nov 00:02Z, vn_b5b6f567): one row of goal labels above the Inbox, made only from the goals of
 * the cards the red and green pills count (no empty goal), so it changes as cards come and go. Every goal is on at
 * first; the first tap shows that goal alone, each further tap turns a goal on or off, Show all puts every goal back
 * (his chat of 26 Nov). Every section and every pill follows. Leaving the Inbox shows every goal again.
 * (the owner 6 Dec, vn_0c14d1ed: "show only the last four hours ... like you can choose the topic. Can we choose,
 * like, in the last two hours"): Last 2 h and Last 4 h lead the same row; a tap turns one on, a second tap shows every time again.
 */
export function InboxGoalLabels() {
  const { keep } = useProject();
  const { data: statuses } = useStatusBatch();
  // the very lists the pills count, before any goal is hidden (lib/inbox, components/Layout TopBarPills)
  const blocked = useBlocked(statuses, { keep });
  const reviews = useReviewCards({ keep }).cards;
  const idx = useGoalIndex();
  const shownGoals = useShownGoals();
  const win = useWindow();
  // the labels count only the cards of the time window he picked
  const goals = goalsOf([...blocked, ...(reviews ?? [])].filter((i) => inWindow(i, win)), idx);
  useEffect(() => () => (showAllGoals(), showAllTimes()), []);
  // a goal he turned on whose cards all left the inbox is dropped; none left, every goal is on again
  const names = goals.map((g) => g.name).join("\n");
  // (the owner 15 Dec) the short word before the colon; two objectives of one project both show whole
  const labels = goalLabels(goals.map((g) => g.name));
  useEffect(() => {
    if (!statuses || statuses.loading || !reviews) return;
    keepGoals(new Set(names.split("\n")));
  }, [names, shownGoals, statuses, reviews]);
  return (
    // one row: on a phone it scrolls sideways (never a screen of labels above the cards), on a laptop it wraps
    <nav
      className="-mx-4 mb-3 flex items-center gap-1.5 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 [&::-webkit-scrollbar]:hidden"
      aria-label="Goals"
      data-testid="inbox-goals"
    >
      {WINDOWS.map((h) => (
        <button
          key={h}
          type="button"
          onClick={() => tapWindow(h)}
          aria-pressed={win === h}
          title={win === h ? "Show every time" : `Show only what came in the last ${h} hours`}
          data-testid="inbox-window"
          data-window={h}
          className={cn(
            "inline-flex min-h-8 shrink-0 items-center whitespace-nowrap rounded-full border px-3 text-[13px] tabular-nums transition-colors",
            win === h ? "border-foreground bg-foreground text-background" : "border-border bg-transparent text-muted-foreground hover:text-foreground",
          )}
        >
          Last {h} h
        </button>
      ))}
      {goals.length >= 2 && <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-border" />}
      {goals.length >= 2 && shownGoals && (
        <button type="button" onClick={() => showAllGoals()} className="min-h-8 shrink-0 px-1 text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground" data-testid="inbox-goals-all">
          Show all
        </button>
      )}
      {goals.length >= 2 && goals.map((g) => {
        const on = !shownGoals || shownGoals.has(g.name);
        return (
          <button
            key={g.name}
            type="button"
            onClick={() => tapGoal(g.name)}
            aria-pressed={on}
            title={!shownGoals ? `Show only ${g.name}` : on ? `Hide ${g.name}` : `Show ${g.name} too`}
            data-testid="inbox-goal"
            data-goal={g.name}
            className={cn(
              "inline-flex min-h-8 shrink-0 items-center whitespace-nowrap gap-1.5 rounded-full border px-3 text-[13px] transition-colors",
              // every goal on: quiet labels; once he picks, the goals he picked are filled dark, the rest muted
              !shownGoals ? "border-foreground/25 bg-accent text-foreground" : on ? "border-foreground bg-foreground text-background" : "border-border bg-transparent text-muted-foreground/80 hover:text-foreground",
            )}
          >
            <span data-testid="inbox-goal-name">{labels.get(g.name) ?? g.name}</span>
            {/* the count is its own small badge beside the name, never glued to it */}
            <span
              className={cn("ml-0.5 inline-flex min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] leading-5 tabular-nums", shownGoals && on ? "bg-background/20 text-background" : "bg-foreground/10 text-muted-foreground")}
              data-testid="inbox-goal-count"
            >
              {g.count}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
