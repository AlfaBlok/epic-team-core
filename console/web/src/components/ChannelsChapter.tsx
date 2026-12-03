import type { ChannelRow, ChannelsChapter } from "@/api/campaign-types";
import { cn } from "@/lib/utils";

/**
 * A campaign's Channels chapter (the owner, WhatsApp 24 Nov 20:37Z: "by default has a chapter which is
 * channels. And then they need to be switched on and in green"). Answer first (how many on, how many green), then every
 * channel as one stop on a line, coloured by its state, then one row per channel: on or off and why, its account, its
 * status and how it is measured. A campaign born before the chapter shows what we already know.
 */
const DOT: Record<ChannelRow["state"], string> = {
  green: "bg-emerald-600",
  amber: "bg-amber-500",
  red: "bg-red-600",
  off: "border border-muted-foreground/40 bg-transparent",
};
const WORD: Record<ChannelRow["state"], string> = { green: "Green", amber: "On, not green yet", red: "Signed out", off: "Off" };

export function ChannelsChapterTab({ chapter }: { chapter: ChannelsChapter | undefined }) {
  if (!chapter) return <p className="text-sm text-muted-foreground" data-testid="channels-chapter-none">This campaign's channels are not readable now.</p>;
  const { rows, on, green } = chapter;
  return (
    <section className="grid min-w-0 gap-5" data-testid="channels-chapter" data-born={chapter.born ? "yes" : "no"}>
      <div className="grid gap-1 rounded-xl border bg-card p-4" data-testid="channels-answer">
        <p className="text-lg font-medium">
          {on} of {rows.length} channels on, {green} green
        </p>
        <p className="text-sm text-muted-foreground">
          {chapter.born ? "Every campaign is born with this chapter. Switch a channel on, then it turns green once it is signed in and posting." : "Filled from what we know: the plan, the live posts and the sign-in check."}
        </p>
      </div>
      <ol className="relative grid grid-cols-4 gap-y-4 sm:grid-cols-8" aria-label="Channels" data-testid="channels-line">
        <span className="absolute left-[6%] right-[6%] top-[7px] hidden h-px bg-border sm:block" aria-hidden />
        {rows.map((r) => (
          <li key={r.key} className="relative grid justify-items-center gap-1 text-center" data-testid="channels-stop" data-state={r.state}>
            <span className={cn("h-3.5 w-3.5 rounded-full", DOT[r.state])} aria-hidden />
            <span className="text-xs font-medium leading-tight">{r.name}</span>
            <span className="text-[11px] leading-tight text-muted-foreground">{WORD[r.state]}</span>
          </li>
        ))}
      </ol>
      <ul className="grid divide-y rounded-xl border bg-card" data-testid="channels-rows">
        {rows.map((r) => (
          <li key={r.key} id={`channel-${r.key}`} className="grid min-w-0 scroll-mt-4 gap-1 p-3 text-sm sm:grid-cols-[9rem_1fr_1fr_1.3fr] sm:items-baseline sm:gap-3" data-testid="channels-row" data-key={r.key} data-on={r.on ? "yes" : "no"}>
            <span className="flex items-center gap-2 font-medium">
              <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", DOT[r.state])} aria-hidden />
              {r.name}
            </span>
            <span className={cn("min-w-0 break-words", !r.account && "text-muted-foreground")}>{r.account ?? (r.on ? "No account yet" : "No account")}</span>
            <span className="min-w-0">
              {r.status}
              <span className="block text-xs text-muted-foreground">{r.on ? `On: ${r.why}` : "Not switched on yet"}</span>
            </span>
            <span className="min-w-0 text-muted-foreground">{r.measure}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
