import { api, type ReviewItem } from "@/api";
import type { SentBackCard, UrgentInWork } from "@/api/review-types";
import { useSharedQuery } from "@/lib/data";
import { inWorkKey } from "@/lib/inbox";
import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { RelTime } from "@/components/common";
import { cn } from "@/lib/utils";
import { ThoughtBox } from "@/components/afterClose";
import { FoldSection, sortSection, useSectionOpen, useSectionSort } from "@/components/homeSection";
import { useSlotReady } from "@/components/slot";
import { saysNeedle, useSearchNeedle } from "@/lib/inboxSearch";
import { stillInWork, workerName } from "@/components/urgentInWork";

/**
 * E948-S313 (the owner's voice note vn_9d46f507, 8 Dec 23:49Z: "a section in the inbox which shows all the things that are
 * cooking. It's not waiting on me. It's like stuff in progress. And if it's a ticket that is marked urgent, then those show
 * in the urgent section, but otherwise, they're in this in progress"). Every ticket in work that is not urgent, one grey
 * line each, built like Urgent's grey lines (E948-S295): collapsed it reads the name from his newest request, its worker
 * and its age; a tap opens it, and its only action is a comment that goes straight to the worker on it. Nothing here waits
 * on him, so it is counted in no pill.
 */
export const IN_PROGRESS_SECTION = "In progress";

/** the in-work rows to draw: not one whose result card is already in his inbox, not one Sent back, in progress shows. */
export function inProgressRows(rows: UrgentInWork[] | undefined, reviews: Pick<ReviewItem, "ref" | "repo" | "kept" | "face">[] | undefined, sentBack: Pick<SentBackCard, "repo" | "ref" | "state">[] | undefined): UrgentInWork[] {
  const back = new Set((sentBack ?? []).filter((c) => c.state === "in_progress").map((c) => inWorkKey(c.repo, c.ref)));
  return stillInWork(rows, reviews).filter((r) => !back.has(inWorkKey(r.repo, r.code)));
}

const whoOf = (r: UrgentInWork) => (r.worker ? workerName(r.worker) : r.who ?? "No worker yet");

export function InProgressLine({ row }: { row: UrgentInWork }) {
  const [open, setOpen] = useState(false);
  const id = `in-progress-line-${row.repo}-${row.code}`;
  const at = row.askedAt ?? row.filedAt;
  return (
    <li className="min-w-0 rounded-md bg-muted/60 text-muted-foreground" data-testid="in-progress" data-row={`${row.repo}/${row.code}`} data-stage={row.stage} data-open={open ? "" : undefined}>
      <button type="button" className="flex min-h-11 w-full min-w-0 items-center gap-2 px-3 py-2 text-left text-sm" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} data-testid="in-progress-line">
        <ChevronRight aria-hidden className={cn("h-3.5 w-3.5 shrink-0 transition-transform", open && "rotate-90")} />
        {/* a phone keeps the name whole on its line, worker and age under it; wider, all three on one line */}
        <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-2">
          <span className="min-w-0 truncate sm:flex-1">{row.name}</span>
          <span className="flex min-w-0 items-center gap-2 text-xs">
            <span className="min-w-0 truncate sm:max-w-[16rem]" data-testid="in-progress-worker">
              {whoOf(row)}
            </span>
            {at && (
              <span className="shrink-0" data-testid="in-progress-age">
                · <RelTime iso={at} />
              </span>
            )}
          </span>
        </span>
      </button>
      {open && (
        <div id={id} className="grid gap-2 border-t border-border/60 px-3 pb-3 pt-2 text-sm" data-testid="in-progress-open">
          <p data-testid="in-progress-stage">
            {row.stageText} · {whoOf(row)}
            {at && (
              <>
                {" · asked "}
                <RelTime iso={at} />
              </>
            )}
          </p>
          {row.lastStep && (
            <p className="text-xs" data-testid="in-progress-step">
              Last step <RelTime iso={row.lastStep.at} />: {row.lastStep.text}
            </p>
          )}
          {row.spine && (
            <ThoughtBox
              card={{ kind: "review", repo: row.repo, path: row.spine, ref: row.code, title: row.name }}
              stage="in_progress"
              label="Comment to the worker"
              placeholder="Anything the worker should know now."
              sendLabel="Send to the worker"
              sentLabel="Sent. The worker has it now."
              testid="in-progress-comment"
            />
          )}
        </div>
      )}
    </li>
  );
}

/** his inbox's In progress section: every non-urgent ticket in work, one grey line each, folded when he lands. */
export function InboxInProgress() {
  const q = useSharedQuery<{ rows: UrgentInWork[] }>("in-progress", () => api.listInProgress(), { tag: "inbox" });
  const reviews = useSharedQuery<ReviewItem[]>("review-items", () => api.listReviewItems(), { tag: "inbox" });
  const sent = useSharedQuery<SentBackCard[]>("sent-back-cards", () => (api.listSentBackCards ? api.listSentBackCards() : Promise.resolve([] as SentBackCard[])), { tag: "inbox" });
  const ready = (!!q.data || !!q.error) && (!!reviews.data || !!reviews.error);
  useSlotReady(ready);
  const needle = useSearchNeedle();
  const [open, setOpen] = useSectionOpen("in-progress", false);
  const all = q.error ? [] : inProgressRows(q.data?.rows, reviews.data ?? [], sent.data);
  // the owner 15 Dec: the Inbox's one sort, by the age each line shows (when he asked, else when it was filed)
  const [sort] = useSectionSort("in-progress");
  const rows = sortSection(needle ? all.filter((r) => saysNeedle(needle, r.name, r.code)) : all, sort, (r) => r.askedAt ?? r.filedAt);
  if (!rows.length) return null;
  return (
    <FoldSection title={IN_PROGRESS_SECTION} count={rows.length} tone="info" testId="in-progress" bodyTestId="in-progress-section" open={open || !!needle} onToggle={setOpen}>
      <p className="mb-2 text-xs text-muted-foreground">Work the team is on now. Nothing here waits on you. Tap one to tell its worker something.</p>
      <ul className="grid min-w-0 grid-cols-1 gap-1.5" data-testid="in-progress-list">
        {rows.map((r) => (
          <InProgressLine key={`${r.repo}/${r.code}`} row={r} />
        ))}
      </ul>
    </FoldSection>
  );
}
