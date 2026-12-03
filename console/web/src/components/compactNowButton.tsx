import { useEffect, useRef, useState } from "react";
import { Layers } from "lucide-react";
import { api } from "@/api";
import type { CompactNowRun } from "@/api/client";
import { Button } from "@/components/ui/button";
import { PHONE_TAP } from "@/components/common";
import { invalidate } from "@/lib/data";
import { cn } from "@/lib/utils";

/** how often the button asks whether the pass is done while it runs */
export const COMPACT_POLL_MS = 5_000;

/**
 * E948-S248 (the owner's note e-d1637e, 3 Dec: "when I'm online, if I'm on my phone, I want to be able to press that
 * button, and then that is, is triggered ... It may take a few minutes, but it's like an off-sync compaction, UX
 * triggered"). One button on the inbox's header: it starts this workspace's merge pass (related cards become one card)
 * in the background, says "Compacting…" while it runs, and when it ends the inbox reads its cards again and one quiet
 * line says what changed. The timed pass runs every six hours; this is the one he presses in between.
 */
export function CompactNowButton({ className }: { className?: string }) {
  const [run, setRun] = useState<CompactNowRun | undefined>();
  const [pressed, setPressed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const live = useRef(true);
  const running = run?.state === "running";

  const poll = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      api
        .compactNowStatus()
        .then((r) => {
          if (!live.current) return;
          setRun(r);
          if (r.state === "running") return poll();
          if (r.state === "done") invalidate("inbox", "own");
        })
        .catch(() => live.current && poll());
    }, COMPACT_POLL_MS);
  };

  useEffect(() => {
    live.current = true;
    // a run started on another screen (or before a reload) shows as running here too
    api
      .compactNowStatus()
      .then((r) => {
        if (!live.current) return;
        if (r.state === "running") {
          setRun(r);
          poll();
        }
      })
      .catch(() => undefined);
    return () => {
      live.current = false;
      clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const press = () => {
    if (running || pressed) return;
    setPressed(true);
    api
      .compactNow()
      .then((r) => {
        if (!live.current) return;
        setRun(r);
        if (r.state === "running") poll();
      })
      .catch((e: unknown) => live.current && setRun({ state: "failed", result: e instanceof Error ? e.message : String(e) }))
      .finally(() => live.current && setPressed(false));
  };

  const line =
    run?.state === "running"
      ? "Merging related cards in the background. This takes a few minutes."
      : run?.state === "done"
        ? `Inbox compacted${run.result ? `: ${run.result}.` : "."}`
        : run?.state === "failed"
          ? `Compacting did not finish${run.result ? `: ${run.result}` : "."} Press again.`
          : undefined;

  return (
    <div className={cn("flex min-w-0 flex-col items-start gap-1 sm:items-end", className)} data-testid="compact-now">
      <Button
        variant="outline"
        size="sm"
        className={cn("gap-1.5", PHONE_TAP)}
        disabled={running || pressed}
        onClick={press}
        data-testid="compact-now-button"
        data-state={run?.state ?? "idle"}
        title="Merge related cards into one card now. It also runs by itself every six hours."
      >
        <Layers className={cn("h-4 w-4", running && "animate-pulse")} />
        {running || pressed ? "Compacting…" : "Compact now"}
      </Button>
      {line && (
        <div className={cn("max-w-xs text-xs [overflow-wrap:anywhere] sm:text-right", run?.state === "failed" ? "text-destructive" : "text-muted-foreground")} data-testid="compact-now-line" role="status">
          {line}
        </div>
      )}
    </div>
  );
}
