import { api, type ReviewItem } from "@/api";
import type { UrgentInWork } from "@/api/review-types";
import { useSharedQuery } from "@/lib/data";
import { inWorkKey, quietKept } from "@/lib/inbox";
import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { RelTime } from "@/components/common";
import { cn } from "@/lib/utils";
import { ThoughtBox } from "@/components/afterClose";

/**
 * E948-S289 (the owner's desk chat, 7 Dec ~19:25Z: "is the phone request I made lost again?????? I asked about 20 min ago,
 * NOTHING?????"). The moment a request is filed URGENT, a status card stands at the top of his Urgent section: what he
 * asked, its stage, the worker on it and its last step, refreshed with the inbox. It goes the moment that row's own
 * result card is in his inbox. It asks nothing of him, so it is drawn but never counted in a pill.
 */
export const STEP_WORD: Record<UrgentInWork["stage"], string> = { filed: "Filed", "in work": "In work", stuck: "Stuck", checking: "Checking" };

/** the urgent rows still in work whose result card is not yet in the inbox (a quiet kept line is not a result card). */
export function stillInWork(rows: UrgentInWork[] | undefined, reviews: Pick<ReviewItem, "ref" | "repo" | "kept" | "face">[] | undefined): UrgentInWork[] {
  if (!rows?.length) return [];
  const have = new Set((reviews ?? []).filter((r) => !quietKept(r)).map((r) => inWorkKey(r.repo, r.ref)));
  return rows.filter((r) => !have.has(inWorkKey(r.repo, r.code)));
}

export function useUrgentInWork() {
  const q = useSharedQuery<{ rows: UrgentInWork[] }>("urgent-in-work", () => api.listUrgentInWork(), { tag: "inbox" });
  const reviews = useSharedQuery<ReviewItem[]>("review-items", () => api.listReviewItems(), { tag: "inbox" }).data;
  return { rows: q.error ? [] : reviews ? stillInWork(q.data?.rows, reviews) : [], ready: !!q.data || !!q.error };
}

export const workerName = (run?: string) => (run ? `Worker ${run.replace(/^run_/, "").slice(0, 8)}` : "No worker yet");

/**
 * E948-S295 (the owner's chat 7 Dec ~20:30Z, with a screenshot: the on-its-way cards looked like cards and sat above the
 * ready ones). Urgent shows his ready cards first; each request still in work is one grey line below them. A tap opens it:
 * where it stands, and one action only, a comment that goes straight to the worker on it.
 */
export function UrgentInWorkLine({ row }: { row: UrgentInWork }) {
  const [open, setOpen] = useState(false);
  const id = `urgent-line-${row.repo}-${row.code}`;
  return (
    <li className="min-w-0 rounded-md bg-muted/60 text-muted-foreground" data-testid="urgent-in-work" data-row={`${row.repo}/${row.code}`} data-stage={row.stage} data-late={row.late ? "" : undefined} data-open={open ? "" : undefined}>
      <button
        type="button"
        className="flex min-h-11 w-full min-w-0 items-center gap-2 px-3 py-2 text-left text-sm"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        data-testid="urgent-in-work-line"
      >
        <ChevronRight aria-hidden className={cn("h-3.5 w-3.5 shrink-0 transition-transform", open && "rotate-90")} />
        <span className="min-w-0 flex-1 truncate">{row.name}</span>
        <span className="shrink-0 text-xs" data-testid="urgent-in-work-word">
          {row.late ? "May be delayed" : STEP_WORD[row.stage]}
        </span>
      </button>
      {open && (
        <div id={id} className="grid gap-2 border-t border-border/60 px-3 pb-3 pt-2 text-sm" data-testid="urgent-in-work-open">
          <p data-testid="urgent-in-work-stage">
            {row.stageText} · {workerName(row.worker)}
            {/* E948-S148: asked when THIS round was asked (his newest request), never the ticket's first request */}
            {(row.askedAt ?? row.filedAt) && (
              <>
                {" · asked "}
                <RelTime iso={(row.askedAt ?? row.filedAt)!} />
              </>
            )}
          </p>
          {row.lastStep && (
            <p className="text-xs" data-testid="urgent-in-work-step">
              Last step <RelTime iso={row.lastStep.at} />: {row.lastStep.text}
            </p>
          )}
          {row.late && (
            <p className="text-xs" data-testid="urgent-late-why">
              Past its 30 minutes. {row.late.why}
            </p>
          )}
          {row.spine && (
            <ThoughtBox
              card={{ kind: "review", repo: row.repo, path: row.spine, ref: row.code, title: row.name }}
              stage="urgent"
              label="Comment to the worker"
              placeholder="Anything the worker should know now."
              sendLabel="Send to the worker"
              sentLabel="Sent. The worker has it now."
              testid="urgent-comment"
            />
          )}
        </div>
      )}
    </li>
  );
}

/** the requests still in work, one grey line each, below his ready cards in Urgent. */
export function UrgentInWorkLines({ rows }: { rows: UrgentInWork[] }) {
  if (!rows.length) return null;
  return (
    <div className="mt-[18px] grid min-w-0 gap-2" data-testid="urgent-in-work-list">
      <p className="text-xs text-muted-foreground">In progress</p>
      <ul className="grid min-w-0 grid-cols-1 gap-1.5">
        {rows.map((r) => (
          <UrgentInWorkLine key={`${r.repo}/${r.code}`} row={r} />
        ))}
      </ul>
    </div>
  );
}
