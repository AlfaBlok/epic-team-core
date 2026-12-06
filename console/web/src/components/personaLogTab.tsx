import { api } from "@/api";
import type { PersonaStep, StepLabel } from "@/api/totem-types";
import { ErrorBox, Loading } from "@/components/common";
import { useQuery } from "@/lib/data";
import { cn } from "@/lib/utils";
import { useMemo, useState } from "react";

/**
 * A wheel's Log tab. The owner, 24 Nov 05:11Z (Log/2026-11-24.md#^e-0a42dd): "I want to see a list of all
 * the things that happened that I didn't necessarily articulate, but that ... this persona, decided to carry, which
 * ultimately ... was a step in the direction of accomplishing the goal" and "we should be able to label, was this ... a
 * correct one or an incorrect one?". Answer first (the count of correct steps nobody asked for), then the steps the team
 * chose, each with one tap: Correct or Not correct. Every step of the wheel is one switch away.
 */
const PAGE = 40;
const when = (at: string) => {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? at : d.toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });
};

/** codes his eyes never meet: ticket and ask codes, run, note and milestone ids, shas, paths, bracketed notes. */
const CODE = /\b(?:[A-Z]{1,4}\d*-[A-Z]{1,2}\d+[a-z]?|run_[\w-]+|vn_[0-9a-f]+|ms_[\w-]+|call_[0-9a-f]+|e-[0-9a-f]{6}|(?=[0-9a-f]*\d)[0-9a-f]{7,40})\b|\[[^\]]*\]|\S+\/\S+\.(?:py|ts|tsx|md|json|jsonl|sh)\b/g;
export function withoutCodes(text: string): string {
  return text
    .replace(CODE, "")
    .replace(/\(\s*[,;:·]*\s*\)/g, "")
    .replace(/\s+([,;:.)])/g, "$1")
    .replace(/([(:,;])\s*[,;:]+/g, "$1")
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s,;:·-]+/, "")
    .trim();
}
/**
 * The step in plain words. The owner on the Log tab, 6 Dec: "Impossible to understand. It uses a lot of
 * codes, and it's just impossible to understand for a human." The plain sentence the log carries, else the report with
 * its codes taken out; the report itself, its ticket and task only in the hover.
 */
export function stepWords(s: PersonaStep): string {
  return s.plain || withoutCodes(s.did) || s.did;
}
export function stepHover(s: PersonaStep): string {
  return [s.row && `Ticket ${s.row}`, s.from && `Task: ${s.from}`, `Report: ${s.did}`].filter(Boolean).join("\n");
}

export function PersonaLogTab({ wheel }: { wheel: string }) {
  const { data, error, loading } = useQuery(() => api.getPersonaLog(wheel), [wheel]);
  const [all, setAll] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const { steps, tap, failed } = useStepLabels(data?.steps);
  if (error) return <ErrorBox error={error} />;
  if (loading || !data) return <Loading />;
  const chose = steps.filter((s) => !s.asked);
  const correct = chose.filter((s) => s.label === "correct").length;
  const wrong = chose.filter((s) => s.label === "incorrect").length;
  const list = (all ? steps : chose).slice(0, shown);
  return (
    <section className="grid min-w-0 gap-4" data-testid="persona-log-tab" data-wheel={wheel} data-steps={steps.length}>
      <div className="grid gap-1 rounded-xl border bg-card p-4" data-testid="persona-log-answer">
        <p className="text-2xl font-semibold tabular-nums">
          {correct} correct step{correct === 1 ? "" : "s"} nobody asked for
        </p>
        <p className="text-sm text-muted-foreground">
          Last {data.days} days: {steps.length} steps in this life cycle, {steps.length - chose.length} on your asks, {chose.length} the team chose. You labelled {correct} correct, {wrong} not correct,{" "}
          {chose.length - correct - wrong} wait for your tap.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm" role="tablist">
        <button type="button" role="tab" aria-selected={!all} className={cn("min-h-11 rounded-full border px-4", !all && "bg-foreground text-background")} onClick={() => (setAll(false), setShown(PAGE))}>
          The team chose ({chose.length})
        </button>
        <button type="button" role="tab" aria-selected={all} className={cn("min-h-11 rounded-full border px-4", all && "bg-foreground text-background")} onClick={() => (setAll(true), setShown(PAGE))}>
          Every step ({steps.length})
        </button>
      </div>
      {failed && <p className="text-sm text-destructive" data-testid="persona-log-failed">Not saved: {failed}</p>}
      {list.length === 0 ? (
        <p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">No step logged in this life cycle in the last {data.days} days.</p>
      ) : (
        <ol className="grid gap-2" data-testid="persona-log-steps">
          {list.map((s) => (
            <li key={s.id} id={s.id} className="grid min-w-0 gap-1 rounded-lg border p-3" data-testid="persona-step" data-asked={s.asked} data-label={s.label ?? ""}>
              <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
                <span>{when(s.at)}</span>
                <span className="font-medium text-foreground">{s.persona}</span>
                <span>{s.asked ? "on your ask" : "the team chose"}</span>
              </p>
              <p className="min-w-0 break-words text-sm" title={stepHover(s)} data-testid="persona-step-words">
                {stepWords(s)}
              </p>
              {s.kr && <p className="min-w-0 break-words text-xs text-muted-foreground">Toward: {withoutCodes(s.kr)}</p>}
              {!s.asked && <StepLabelButtons step={s} onTap={(l) => void tap(s, l)} />}
            </li>
          ))}
        </ol>
      )}
      {(all ? steps : chose).length > shown && (
        <button type="button" className="min-h-11 rounded-md border px-4 text-sm" onClick={() => setShown((n) => n + PAGE)}>
          Show {Math.min(PAGE, (all ? steps : chose).length - shown)} more
        </button>
      )}
    </section>
  );
}

/** his labels on a list of steps: one tap sets it, the same tap again clears it; shown at once, undone if the save fails. */
export function useStepLabels(from: PersonaStep[] | undefined) {
  const [mine, setMine] = useState<Record<string, StepLabel | "clear">>({});
  const [failed, setFailed] = useState<string | undefined>();
  const [saving, setSaving] = useState(0);
  const steps = useMemo(() => (from ?? []).map((s) => (mine[s.id] ? { ...s, label: mine[s.id] === "clear" ? undefined : (mine[s.id] as StepLabel) } : s)), [from, mine]);
  const tap = async (s: PersonaStep, label: StepLabel) => {
    const next = s.label === label ? "clear" : label;
    setMine((m) => ({ ...m, [s.id]: next }));
    setFailed(undefined);
    setSaving((n) => n + 1);
    try {
      await api.labelStep(s.id, next);
    } catch (e) {
      setMine((m) => ({ ...m, [s.id]: s.label ?? "clear" }));
      setFailed(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving((n) => n - 1);
    }
  };
  return { steps, tap, failed, saving };
}

/** the two buttons on a step the team chose: the Log tab's and his inbox card's are this one piece. */
export function StepLabelButtons({ step, onTap }: { step: PersonaStep; onTap: (l: StepLabel) => void }) {
  return (
    <div className="mt-1 flex gap-2">
      {(["correct", "incorrect"] as const).map((l) => (
        <button
          key={l}
          type="button"
          aria-pressed={step.label === l}
          data-testid={`label-${l}`}
          className={cn("min-h-11 rounded-md border px-4 text-sm", step.label === l && (l === "correct" ? "border-emerald-700 bg-emerald-700 text-white" : "border-foreground bg-foreground text-background"))}
          onClick={() => onTap(l)}
        >
          {l === "correct" ? "Correct" : "Not correct"}
        </button>
      ))}
    </div>
  );
}

/** an ask card's link to an objective's Log tab (`/sets/<id>?tab=log`): the wheel whose steps the card can label in place. */
export function logTabWheel(...texts: (string | null | undefined)[]): string | undefined {
  for (const t of texts) {
    const m = t && /\/sets\/([\w:-]+)\?(?:[^\s#]*&)?tab=log\b/.exec(t);
    if (m) return decodeURIComponent(m[1]!);
  }
  return undefined;
}

/**
 * Label right on his inbox card, where he already looks. One step the team chose at a time, the Log tab's own
 * two buttons, then the next; the count of his labels against the ten the ask names. The Log tab keeps every step.
 */
export function StepLabelQueue({ wheel, target = 10 }: { wheel: string; target?: number }) {
  const { data, error, loading } = useQuery(() => api.getPersonaLog(wheel), [wheel]);
  const { steps, tap, failed, saving } = useStepLabels(data?.steps);
  const [done, setDone] = useState<string[]>([]);
  if (error) return <ErrorBox error={error} />;
  if (loading || !data) return <Loading />;
  const chose = steps.filter((s) => !s.asked);
  const labelled = chose.filter((s) => s.label).length;
  const next = chose.find((s) => !s.label && !done.includes(s.id));
  const last = done.length ? chose.find((s) => s.id === done[done.length - 1]) : undefined;
  return (
    <div className="mt-3 grid min-w-0 gap-2 rounded-lg border p-3" data-testid="step-label-queue" data-wheel={wheel} data-labelled={labelled}>
      <p className="text-sm font-medium tabular-nums" data-testid="step-label-count">
        {labelled < target ? `${labelled} of ${target} labelled` : `${labelled} labelled, the ${target} asked for are done`}
        {saving > 0 && <span className="ml-2 font-normal text-muted-foreground" data-testid="step-label-saving">Saving {saving}, keep this open</span>}
      </p>
      {failed && <p className="text-sm text-destructive">Not saved: {failed}</p>}
      {next ? (
        <div className="grid min-w-0 gap-1" data-testid="step-label-next" data-step={next.id}>
          <p className="text-xs text-muted-foreground">
            {when(next.at)} · <span className="font-medium text-foreground">{next.persona}</span> chose this
          </p>
          <p className="min-w-0 break-words text-sm" title={stepHover(next)} data-testid="persona-step-words">
            {stepWords(next)}
          </p>
          {next.kr && <p className="min-w-0 break-words text-xs text-muted-foreground">Toward: {withoutCodes(next.kr)}</p>}
          <StepLabelButtons
            step={next}
            onTap={(l) => {
              setDone((d) => [...d, next.id]);
              void tap(next, l);
            }}
          />
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">No step waits for your tap.</p>
      )}
      {last && (
        <button type="button" className="w-fit text-xs text-muted-foreground underline" data-testid="step-label-undo" onClick={() => (setDone((d) => d.slice(0, -1)), last.label && void tap(last, last.label))}>
          Undo the last one
        </button>
      )}
    </div>
  );
}
