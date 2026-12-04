import { useState } from "react";
import { api } from "@/api";
import type { DayGoalBody } from "@/api/client";
import { Button } from "@/components/ui/button";
import { mutate, useQuery } from "@/lib/data";

/**
 * Today's goal, the daily standup (his note e-b6bad4, 4 Dec: "Can we support this natively? Like,
 * this is like the daily standup"). One card on his Home, under the Call: the few things he set for today, each ticked
 * when done, Close, and what the day's end does with the open ones. Every persona's wake opens on the same list
 * (docs/day-goal.json in the workspace data, the one source). Phone first: big tap rows, one column.
 */
const DOW = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const say = (iso: string) => {
  const d = new Date(`${iso}T12:00:00Z`);
  return `${DOW[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
};

export function DayGoalCard() {
  const q = useQuery(() => api.getDayGoal(), []);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const d = q.data;
  if (!d) return null;
  const run = async (fn: () => Promise<DayGoalBody>) => {
    setBusy(true);
    setErr("");
    try {
      await mutate(fn);
      return true;
    } catch (x) {
      setErr((x as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const c = d.current;
  const open = c ? c.items.filter((i) => !i.done).length : 0;
  return (
    <section className="mb-6 grid min-w-0 max-w-3xl gap-3 rounded-lg border bg-card p-4" data-testid="day-goal" aria-label="Today's goal">
      <header className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="text-base font-semibold">
          Today{c && typeof c.day === "number" ? `, day ${c.day}` : ""}
        </h2>
        <span className="text-sm text-muted-foreground">
          {say(c?.date ?? d.today)}
          {c ? ` · ${open ? `${open} of ${c.items.length} open` : "all done"}` : ""}
        </span>
      </header>
      {c && !editing && (
        <>
          <ol className="grid gap-1" data-testid="day-goal-items">
            {c.items.map((it, i) => (
              <li key={i}>
                <label className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-md px-1 hover:bg-muted/50">
                  <input
                    type="checkbox"
                    className="size-5 shrink-0 accent-primary"
                    checked={!!it.done}
                    disabled={busy}
                    onChange={(e) => void run(() => api.tickDayGoal(i, e.target.checked))}
                    data-testid={`day-goal-tick-${i}`}
                  />
                  <span className={it.done ? "text-muted-foreground line-through" : ""}>{it.text}</span>
                </label>
              </li>
            ))}
          </ol>
          {c.carriedFrom && <p className="text-sm text-muted-foreground">Carried from {say(c.carriedFrom)}.</p>}
          <p className="text-sm text-muted-foreground">Every agent reads this first when it wakes.</p>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" className="min-h-[40px]" disabled={busy} onClick={() => setEditing(true)} data-testid="day-goal-edit">
              Change
            </Button>
            <Button size="sm" variant="outline" className="min-h-[40px]" disabled={busy} onClick={() => void run(() => api.closeDayGoal())} data-testid="day-goal-close">
              Close for today
            </Button>
            <label className="flex min-h-[40px] items-center gap-2 text-sm text-muted-foreground">
              At day end
              <select
                className="rounded-md border bg-background px-2 py-1 text-sm text-foreground"
                value={c.atDayEnd ?? "carry"}
                disabled={busy}
                onChange={(e) => void run(() => api.dayGoalAtDayEnd(e.target.value as "carry" | "close"))}
                data-testid="day-goal-day-end"
              >
                <option value="carry">carry open ones to tomorrow</option>
                <option value="close">close it</option>
              </select>
            </label>
          </div>
        </>
      )}
      {(!c || editing) && (
        <DayGoalForm
          initial={c ? c.items.map((i) => i.text).join("\n") : ""}
          day={c?.day ?? lastDay(d)}
          busy={busy}
          onCancel={c ? () => setEditing(false) : undefined}
          onSave={async (items, day) => {
            if (await run(() => api.setDayGoal({ items, ...(day ? { day } : {}) }))) setEditing(false);
          }}
        />
      )}
      {err && (
        <p className="text-sm text-destructive" role="alert">
          {err}
        </p>
      )}
    </section>
  );
}

/** the next day's number after the last one kept, when he numbers his days. */
function lastDay(d: DayGoalBody): number | undefined {
  const n = d.history.find((h) => typeof h.day === "number")?.day;
  return typeof n === "number" ? n + 1 : undefined;
}

function DayGoalForm({ initial, day, busy, onSave, onCancel }: { initial: string; day?: number; busy: boolean; onSave: (items: string[], day?: number) => void; onCancel?: () => void }) {
  const [text, setText] = useState(initial);
  const [n, setN] = useState(day ? String(day) : "");
  const items = text.split("\n").map((x) => x.trim()).filter(Boolean);
  return (
    <form
      className="grid gap-2"
      data-testid="day-goal-form"
      onSubmit={(e) => {
        e.preventDefault();
        const num = Number(n);
        onSave(items, Number.isInteger(num) && num > 0 ? num : undefined);
      }}
    >
      <label className="text-sm text-muted-foreground" htmlFor="day-goal-text">
        What gets done today, one per line
      </label>
      <textarea
        id="day-goal-text"
        className="min-h-[120px] w-full rounded-md border bg-background p-3 text-base"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={"Set up the clinic\nMy onboarding"}
        data-testid="day-goal-text"
      />
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          Day
          <input className="w-16 rounded-md border bg-background px-2 py-1 text-base" inputMode="numeric" value={n} onChange={(e) => setN(e.target.value.replace(/\D/g, ""))} data-testid="day-goal-day" />
        </label>
        <Button type="submit" size="sm" className="min-h-[40px]" disabled={busy || !items.length} data-testid="day-goal-save">
          {busy ? "Saving…" : "Set for today"}
        </Button>
        {onCancel && (
          <Button type="button" size="sm" variant="ghost" className="min-h-[40px]" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
