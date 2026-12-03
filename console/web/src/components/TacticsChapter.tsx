import { api } from "@/api";
import type { TacticsView } from "@/api/totem-types";
import { useQuery } from "@/lib/data";
import { cn } from "@/lib/utils";

/**
 * The Tactics chapter, one per product, every one read from the same file (docs/engine/tactics.json): each product sees
 * the tactics that name it (the owner: "A tactic describes a behavior ... these tactics need certain abilities: is this
 * tactic possible?"). Answer first (how many can run now), then one stop per tactic on a line, then each tactic whole:
 * what it does, what it needs (each ✓ or ✗ with the reason, read live) and its know-how with where it came from.
 */
type T = TacticsView["tactics"][number];
const DOT: Record<T["now"], string> = { yes: "bg-emerald-600", partly: "bg-amber-500", no: "bg-red-600" };
const WORD: Record<T["now"], string> = { yes: "Possible now", partly: "Partly", no: "Not now" };
const TICK = (ok: boolean | null) => (ok === true ? "✓" : ok === false ? "✗" : "·");

export function TacticsChapterTab({ product }: { product: string }) {
  const { data, error, loading } = useQuery<TacticsView | null>(() => (api.getTactics ? api.getTactics(product) : Promise.resolve(null)), [product]);
  if (loading && !data) return <p className="text-sm text-muted-foreground">Reading the tactics…</p>;
  if (error || !data) return <p className="text-sm text-muted-foreground" data-testid="tactics-chapter-none">{product}'s tactics are not readable now.</p>;
  const n = (k: T["now"]) => data.tactics.filter((t) => t.now === k).length;
  return (
    <section className="grid min-w-0 gap-5" data-testid="tactics-chapter" data-product={product}>
      <div className="grid gap-1 rounded-xl border bg-card p-4" data-testid="tactics-answer">
        <p className="text-lg font-medium">
          {n("yes")} of {data.tactics.length} tactics can run now
        </p>
        <p className="text-sm text-muted-foreground">
          A tactic is one behaviour we never invent twice. Each keeps its know-how, says what it needs and whether it can run.
          {!data.reachable && " The team browser did not answer, so its checks read as missing."}
        </p>
      </div>
      <ol className="flex min-w-0 flex-wrap gap-x-6 gap-y-3" aria-label="Tactics" data-testid="tactics-line">
        {data.tactics.map((t) => (
          <li key={t.id} className="flex items-center gap-2 text-sm" data-testid="tactics-stop" data-now={t.now}>
            <span className={cn("h-3 w-3 shrink-0 rounded-full", DOT[t.now])} aria-hidden />
            <a href={`#tactic-${t.id}`} className="font-medium underline decoration-border underline-offset-4 hover:decoration-foreground">
              {t.name}
            </a>
            <span className="text-xs text-muted-foreground">{WORD[t.now]}</span>
          </li>
        ))}
      </ol>
      <ul className="grid gap-4" data-testid="tactics-list">
        {data.tactics.map((t) => (
          <li key={t.id} id={`tactic-${t.id}`} className="grid min-w-0 scroll-mt-4 gap-3 rounded-xl border bg-card p-4" data-testid="tactic" data-id={t.id} data-now={t.now}>
            <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <h3 className="text-base font-semibold">{t.name}</h3>
              <span className="flex items-center gap-1.5 text-sm">
                <span className={cn("h-2.5 w-2.5 rounded-full", DOT[t.now])} aria-hidden />
                {WORD[t.now]}
              </span>
            </div>
            <p className="text-sm">{t.behaviour}</p>
            <div className="grid min-w-0 gap-4 md:grid-cols-2">
              <div className="min-w-0">
                <h4 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">What it needs</h4>
                <ul className="grid gap-1.5 text-sm" data-testid="tactic-needs">
                  {t.needs.map((x, i) => (
                    <li key={i} className="grid grid-cols-[1rem_1fr] gap-1" data-ok={String(x.ok)}>
                      <span className={cn(x.ok === false && "text-red-700", x.ok === true && "text-emerald-700")}>{TICK(x.ok)}</span>
                      <span className="min-w-0 break-words">
                        {x.what}
                        <span className="block text-xs text-muted-foreground">{x.why}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
              <div className="min-w-0">
                <h4 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Know-how</h4>
                <ul className="grid gap-1.5 text-sm" data-testid="tactic-knowhow">
                  {t.knowHow.map((k, i) => (
                    <li key={i} className="min-w-0 break-words">
                      {k.line}
                      <span className="block text-xs text-muted-foreground">{k.source}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        Read live from the team browser and the repo, again every 10 minutes. One file feeds every product that uses them.
      </p>
    </section>
  );
}
