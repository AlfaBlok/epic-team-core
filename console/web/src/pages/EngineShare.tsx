import type { ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { api } from "@/api";
import type { EngineShare } from "@/api/pursuit-types";
import { useQuery } from "@/lib/data";
import { cn } from "@/lib/utils";

/** the objective this section serves (docs/pursuits.json one-engine); its key results link here too. */
const OBJECTIVE = { id: "one-engine", name: "Kernel: Run every product on one engine" };

/**
 * Engine share. The owner's call call_edd801b7, 29 Nov (Log/2026-11-29.md#^e-5b1cad): "And how many are using
 * like 80% of the kernel? ... this is another kind of piece of like a URL that I want to visit, and I want it to give me a
 * clear answer." A section of the one blueprint: the answer first, then one bar per product against the 80% line, then a
 * short table, how it is measured folded. Every number is read from the code and config by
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

/** where the engine share lives now: a section of the one blueprint, on the Kernel's Blueprint tab. */
export const ENGINE_SHARE_HREF = `/sets/${OBJECTIVE.id}?tab=blueprint&focus=engine-share`;

/**
 * The engine share as a section of the one blueprint (his words on the old page, 3 Dec: "this looks extremely messy ...
 * This page will get lost"): one line, one chart, one short table; how it is measured stays folded.
 */
/** `label`: on the Kernel's Blueprint tab, this section's live, in progress or planned label beside its title. */
export function EngineShareSection({ label }: { label?: ReactNode } = {}) {
  const { data, error, loading } = useQuery(() => (api.getEngineShare ? api.getEngineShare() : Promise.reject(new Error("not here"))), []);
  return (
    <section id="engine-share" className="grid scroll-mt-20 gap-3 rounded-xl border bg-card p-4" data-testid="engine-share">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h2 className="text-base font-semibold">How much of the engine each product runs on</h2>
        {label}
      </div>
      {loading && !data ? (
        <p className="text-sm text-muted-foreground">Reading the engine share…</p>
      ) : error || !data ? (
        <p className="text-sm text-muted-foreground">No engine share reading yet.</p>
      ) : (
        <>
          <p className="text-lg font-medium leading-snug" data-testid="engine-share-answer">
            {data.n} of {data.of} products run on {pct(data.target)} or more of the shared engine.
          </p>
          <Bars data={data} />
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="engine-share-table">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="py-1.5 pr-3 font-medium">Product</th>
                  <th className="py-1.5 pr-3 font-medium">Engine parts</th>
                  <th className="py-1.5 pr-3 font-medium">Not yet on the engine</th>
                  <th className="py-1.5 text-right font-medium">Own code outside</th>
                </tr>
              </thead>
              <tbody>
                {data.products.map((p) => (
                  <tr key={p.id} id={`product-${p.id}`} className="border-b border-dashed last:border-b-0" data-testid="engine-share-product">
                    <td className="py-1.5 pr-3 font-medium">{p.name}</td>
                    <td className="py-1.5 pr-3 tabular-nums">
                      {p.on} of {p.of}
                    </td>
                    <td className="py-1.5 pr-3 text-muted-foreground">{p.parts.filter((x) => !x.on).map((x) => x.name).join(", ") || "none"}</td>
                    <td className="py-1.5 text-right tabular-nums text-muted-foreground">{p.outside.length ? `${p.outside.length} file${p.outside.length === 1 ? "" : "s"}` : "none"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <details className="text-sm" data-testid="engine-share-how">
            <summary className="cursor-pointer text-muted-foreground">How it is measured, {when(data.measuredAt)}</summary>
            <p className="mt-2 text-muted-foreground">{data.rule}</p>
            <ul className="mt-1 grid gap-1">
              {Object.entries(data.tests).map(([id, t]) => (
                <li key={id} className="flex gap-3">
                  <span className="w-24 shrink-0 font-medium">{data.products[0]?.parts.find((x) => x.id === id)?.name ?? id}</span>
                  <span className="text-muted-foreground">{t}</span>
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
    </section>
  );
}

/** the old address: it leads to the section of the one blueprint, so nothing is lost. */
export function EngineSharePage() {
  return <Navigate to={ENGINE_SHARE_HREF} replace />;
}
