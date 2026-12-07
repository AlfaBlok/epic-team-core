import { api, type ReviewItem } from "@/api";
import type { UrgentInWork } from "@/api/review-types";
import { useSharedQuery } from "@/lib/data";
import { CARD_FRAME, CARD_META, CARD_TITLE } from "@/components/cardShell";
import { RelTime } from "@/components/common";
import { cn } from "@/lib/utils";
import { ThoughtBox } from "@/components/afterClose";

/**
 * E948-S289 (the owner's desk chat, 7 Dec ~19:25Z: "is the phone request I made lost again?????? I asked about 20 min ago,
 * NOTHING?????"). The moment a request is filed URGENT, a status card stands at the top of his Urgent section: what he
 * asked, its stage, the worker on it and its last step, refreshed with the inbox. It goes the moment that row's own
 * result card is in his inbox. It asks nothing of him, so it is drawn but never counted in a pill.
 */
const STEPS: UrgentInWork["stage"][] = ["filed", "in work", "checking"];
const STEP_WORD: Record<UrgentInWork["stage"], string> = { filed: "Filed", "in work": "In work", stuck: "Stuck", checking: "Checking" };

/** the urgent rows still in work whose result card is not yet in the inbox. */
export function stillInWork(rows: UrgentInWork[] | undefined, reviews: Pick<ReviewItem, "ref" | "repo">[] | undefined): UrgentInWork[] {
  if (!rows?.length) return [];
  const have = new Set((reviews ?? []).map((r) => `${r.repo ?? ""}/${(r.ref ?? "").toUpperCase()}`));
  return rows.filter((r) => !have.has(`${r.repo}/${r.code.toUpperCase()}`));
}

export function useUrgentInWork() {
  const q = useSharedQuery<{ rows: UrgentInWork[] }>("urgent-in-work", () => api.listUrgentInWork(), { tag: "inbox" });
  const reviews = useSharedQuery<ReviewItem[]>("review-items", () => api.listReviewItems(), { tag: "inbox" }).data;
  return { rows: q.error ? [] : reviews ? stillInWork(q.data?.rows, reviews) : [], ready: !!q.data || !!q.error };
}

const workerName = (run?: string) => (run ? `Worker ${run.replace(/^run_/, "").slice(0, 8)}` : "No worker yet");

export function UrgentInWorkCard({ row }: { row: UrgentInWork }) {
  const at = STEPS.indexOf(row.stage);
  return (
    <div className={cn(CARD_FRAME, "gap-2")} data-testid="urgent-in-work" data-row={`${row.repo}/${row.code}`} data-stage={row.stage} data-late={row.late ? "" : undefined}>
      <div className={CARD_META}>
        <span className="font-medium text-foreground">{row.late ? "Urgent · may be delayed" : "Urgent · on its way"}</span>
        {row.filedAt && (
          <span>
            asked <RelTime iso={row.filedAt} />
          </span>
        )}
      </div>
      <p className={CARD_TITLE}>{row.name}</p>
      <ol className="flex min-w-0 items-center gap-1.5 text-xs" aria-label="Stage">
        {(row.stage === "stuck" ? (["filed", "stuck"] as const) : STEPS).map((s, n) => {
          const done = row.stage === "stuck" ? true : n <= at;
          const now = s === row.stage;
          return (
            <li key={s} className="flex min-w-0 items-center gap-1.5">
              {n > 0 && <span aria-hidden className={cn("h-px w-4 shrink-0", done ? "bg-foreground" : "bg-border")} />}
              <span className={cn("rounded-full border px-2 py-0.5", now ? "border-foreground font-medium text-foreground" : done ? "border-border text-foreground" : "border-border text-muted-foreground")} data-now={now ? "" : undefined}>
                {STEP_WORD[s]}
              </span>
            </li>
          );
        })}
      </ol>
      <p className="text-sm text-foreground" data-testid="urgent-in-work-stage">
        {row.stageText} · <span className="text-muted-foreground">{workerName(row.worker)}</span>
      </p>
      {row.lastStep && (
        <p className="text-xs text-muted-foreground" data-testid="urgent-in-work-step">
          Last step <RelTime iso={row.lastStep.at} />: {row.lastStep.text}
        </p>
      )}
      {row.late && (
        // E948-S289 (the owner 7 Dec ~20:05Z): past 30 minutes with no result, a simple card saying we are working on it,
        // it may be delayed, why, and his reply goes to the ticket's owner
        <div className="grid gap-2 border-t pt-2" data-testid="urgent-late">
          <p className="text-sm text-foreground">
            We are working on it. It is past the 30 minutes and may be delayed.
          </p>
          <p className="text-sm text-muted-foreground" data-testid="urgent-late-why">
            Why: {row.late.why}
          </p>
          {row.spine && (
            <ThoughtBox
              card={{ kind: "review", repo: row.repo, path: row.spine, ref: row.code, title: row.name }}
              stage="in_work"
              label="Reply to the team on this request"
              placeholder="Reply: hurry, change it, or drop it."
              testid="urgent-late-reply"
            />
          )}
        </div>
      )}
    </div>
  );
}

export function UrgentInWorkCards({ rows }: { rows: UrgentInWork[] }) {
  if (!rows.length) return null;
  return (
    <div className="mb-[18px] grid min-w-0 grid-cols-1 gap-[18px]" data-testid="urgent-in-work-list">
      {rows.map((r) => (
        <UrgentInWorkCard key={`${r.repo}/${r.code}`} row={r} />
      ))}
    </div>
  );
}
