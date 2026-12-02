import { useEffect } from "react";
import { api } from "@/api";
import type { EngineShare } from "@/api/pursuit-types";
import { useQuery } from "@/lib/data";
import { cn } from "@/lib/utils";
import { PageTrail } from "@/components/PageTrail";
import { pursuitHref } from "@/lib/pursuitRoutes";

/** the objective this page serves (docs/pursuits.json one-engine); its key results link here too. */
const OBJECTIVE = { id: "one-engine", name: "Kernel: Run every product on one engine" };

/**
 * Engine share. The owner's call call_edd801b7, 29 Nov (Log/2026-11-29.md#^e-5b1cad): "And how many are using
 * like 80% of the kernel? ... this is another kind of piece of like a URL that I want to visit, and I want it to give me a
 * clear answer." The answer first, then one bar per product against the 80% line (a comparison, side by side), then each
 * product's kernel parts and what it runs outside, then how it is measured. Every number is read from the code and config by
 * scripts/engine_checks.py into docs/engine/share.json; this page only shows it.
 */

const pct = (x: number) => `${Math.round(x * 100)}%`;
const when = (iso: string) => {
  const d = new Date(iso.replace(/Z$/, ":00Z"));
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};

function Bars({ data }: { data: EngineShare }) {
  return (
    <figure className="grid gap-3 rounded-lg border bg-card p-4 sm:p-6" data-testid="engine-share-bars">
      {data.products.map((p) => {
        const ok = p.share >= data.target;
        return (
          <a key={p.id} href={`#product-${p.id}`} className="grid grid-cols-[6.5rem_1fr_3rem] items-center gap-3 text-foreground no-underline sm:grid-cols-[8rem_1fr_3.5rem]" data-testid="engine-share-bar">
            <span className="truncate text-sm font-medium">{p.name}</span>
            <span className="relative flex h-6 gap-[3px]">
              {p.parts.map((x) => (
                <span key={x.id} title={`${x.name}: ${x.why}`} className={cn("h-full flex-1 rounded-[3px]", x.on ? (ok ? "bg-emerald-600" : "bg-foreground/70") : "bg-muted")} />
              ))}
              <span className="pointer-events-none absolute -bottom-1.5 -top-1.5 w-px bg-foreground" style={{ left: pct(data.target) }} aria-hidden />
            </span>
            <span className={cn("text-right font-mono text-sm tabular-nums", ok ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground")}>{pct(p.share)}</span>
          </a>
        );
      })}
      <figcaption className="grid grid-cols-[6.5rem_1fr_3rem] gap-3 text-xs text-muted-foreground sm:grid-cols-[8rem_1fr_3.5rem]">
        <span />
        <span className="relative h-4">
          <span className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: pct(data.target) }}>
            {pct(data.target)} line
          </span>
        </span>
        <span />
      </figcaption>
    </figure>
  );
}

function Product({ p, target }: { p: EngineShare["products"][number]; target: number }) {
  const ok = p.share >= target;
  return (
    <section id={`product-${p.id}`} className="scroll-mt-20 rounded-lg border bg-card" data-testid="engine-share-product">
      <header className="flex items-baseline justify-between gap-3 border-b px-4 py-3 sm:px-6">
        <h2 className="text-base font-semibold">{p.name}</h2>
        <span className={cn("text-sm", ok ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground")}>
          {p.on} of {p.of} kernel parts · {pct(p.share)}
        </span>
      </header>
      <ul className="grid px-4 py-2 sm:px-6">
        {p.parts.map((x) => (
          <li key={x.id} className="flex items-baseline gap-3 border-b border-dashed py-1.5 text-sm last:border-b-0">
            <span className={cn("w-4 shrink-0 font-mono", x.on ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground")} aria-label={x.on ? "on the engine" : "not on the engine"}>
              {x.on ? "✓" : "✗"}
            </span>
            <span className="w-24 shrink-0 font-medium">{x.name}</span>
            <span className="min-w-0 break-words text-muted-foreground">{x.why}</span>
          </li>
        ))}
      </ul>
      <div className="border-t px-4 py-3 text-sm sm:px-6">
        <div className="mb-1 text-xs uppercase tracking-wider text-muted-foreground">Runs outside the engine</div>
        {p.outside.length ? (
          <>
            <div>
              {p.outside.length} file{p.outside.length === 1 ? "" : "s"} of its own app or server code
            </div>
            <ul className="mt-1 grid gap-0.5">
              {p.outside.slice(0, 5).map((f) => (
                <li key={f} className="break-all font-mono text-[12px] text-muted-foreground">
                  {f}
                </li>
              ))}
              {p.outside.length > 5 ? <li className="text-xs text-muted-foreground">and {p.outside.length - 5} more</li> : null}
            </ul>
          </>
        ) : (
          <div className="text-muted-foreground">Nothing: none of its own repos holds app or server code.</div>
        )}
      </div>
    </section>
  );
}

export function EngineSharePage() {
  const { data, error, loading } = useQuery(() => (api.getEngineShare ? api.getEngineShare() : Promise.reject(new Error("not here"))), []);
  useEffect(() => {
    document.title = "Engine share";
  }, []);
  if (loading && !data) return <div className="p-6 text-sm text-muted-foreground">Reading the engine share…</div>;
  if (error || !data) return <div className="p-6 text-sm text-muted-foreground">No engine share reading yet.</div>;
  return (
    <div className="mx-auto grid w-full max-w-3xl gap-5 px-4 py-6 sm:px-6" data-testid="engine-share">
      <PageTrail steps={[{ label: "Menu" }, { label: "Tools" }, { label: "Engine share" }]} objective={{ ...OBJECTIVE, to: pursuitHref(OBJECTIVE.id) }} />
      <div className="rounded-lg border border-l-[6px] border-l-foreground/70 bg-card px-4 py-4 sm:px-6" id="answer" data-testid="engine-share-answer">
        <div className="text-[11px] uppercase tracking-wider text-muted-foreground">Engine share</div>
        <h1 className="mt-1 text-2xl font-semibold leading-tight sm:text-3xl">
          {data.n} of {data.of} products run on {pct(data.target)} or more of the shared engine
        </h1>
        <div className="mt-1 text-xs text-muted-foreground">Measured from the code {when(data.measuredAt)}</div>
      </div>
      <Bars data={data} />
      {data.products.map((p) => (
        <Product key={p.id} p={p} target={data.target} />
      ))}
      <section className="grid gap-2 text-sm" id="how" data-testid="engine-share-how">
        <h2 className="text-base font-semibold">How it is measured</h2>
        <p className="text-muted-foreground">{data.rule}</p>
        <ul className="grid gap-1">
          {Object.entries(data.tests).map(([id, t]) => (
            <li key={id} className="flex gap-3">
              <span className="w-24 shrink-0 font-medium">{data.products[0]?.parts.find((x) => x.id === id)?.name ?? id}</span>
              <span className="text-muted-foreground">{t}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
