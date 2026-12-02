import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "@/api";
import type { SiteCount, SiteKpisBody, SiteSource, SiteSourcesBody } from "@/api/types";
import { worldId } from "@/lib/useSocial";
import { useQuery } from "@/lib/data";
import { cn } from "@/lib/utils";

/**
 * Website views (the owner's voice note, 29 Nov: "I need to have a way to navigate to this ... can we
 * get better timelines, please?"): every product website's views per day on one page, reached from the menu (Tools ›
 * Website views), with a time range he picks (a week, a month, three months, everything) drawn as one column per day.
 * The same counts as each product's page and the briefer's site_views: our own counter, one view per visitor and day,
 * no cookie, crawlers and tests left out.
 */
export const WEBSITE_VIEWS_PATH = "website-views";

export const RANGES = [
  { id: "7", label: "Week", days: 7 },
  { id: "30", label: "Month", days: 30 },
  { id: "90", label: "3 months", days: 90 },
  { id: "all", label: "All", days: 0 },
] as const;
export type RangeId = (typeof RANGES)[number]["id"];

const DAY = 86_400_000;
export const dayBack = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) - n * DAY).toISOString().slice(0, 10);
const shortDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const dateOnly = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** the days a range shows, oldest first, ending today (today counts "so far"); All starts at the first counted day. */
export function rangeDays(range: RangeId, today: string, first: string | undefined): string[] {
  const r = RANGES.find((x) => x.id === range) ?? RANGES[1];
  let n: number = r.days;
  if (!n) n = first ? Math.max(1, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / DAY) + 1) : 30;
  return Array.from({ length: n }, (_, i) => dayBack(today, n - 1 - i));
}

const firstDay = (sites: SiteCount[]) => sites.flatMap((s) => s.visits.filter((p) => p.value > 0).map((p) => p.date)).sort()[0];

/** the range picker: four buttons, the pick kept in the address (?range=) so a link opens the same view. */
export function useRange(): [RangeId, (r: RangeId) => void] {
  const [params, setParams] = useSearchParams();
  const raw = params.get("range");
  const range: RangeId = RANGES.some((r) => r.id === raw) ? (raw as RangeId) : "30";
  return [
    range,
    (r) => {
      const next = new URLSearchParams(params);
      next.set("range", r);
      setParams(next, { replace: true });
    },
  ];
}

export function RangePicker({ range, onPick }: { range: RangeId; onPick: (r: RangeId) => void }) {
  return (
    <div className="inline-flex w-fit rounded-lg border bg-card p-0.5 text-xs" role="group" aria-label="Time range" data-testid="views-range">
      {RANGES.map((r) => (
        <button
          key={r.id}
          type="button"
          aria-pressed={range === r.id}
          className={cn("rounded-md px-2.5 py-1", range === r.id ? "bg-foreground font-semibold text-background" : "text-muted-foreground hover:text-foreground")}
          onClick={() => onPick(r.id)}
          data-testid={`views-range-${r.id}`}
        >
          {r.label}
        </button>
      ))}
    </div>
  );
}

/** one site's views over the range: the answer line, then one column per day (yesterday dark green, today light). */
export function SiteViewsChart({ s, today, days, sources, app = false }: { s: SiteCount; today: string; days: string[]; sources?: SiteSource[]; app?: boolean }) {
  const [hover, setHover] = useState<string | null>(null);
  // `app` draws the site's app sign-in page (cloud.<site>/login) instead of the website.
  const series = app ? (s.app?.views ?? []) : s.visits;
  const label = app && s.app ? `${s.app.host} sign-in page` : s.label;
  const url = app && s.app ? s.app.url : s.url;
  const at = (d: string) => series.find((p) => p.date === d)?.value ?? 0;
  const yesterday = dayBack(today, 1);
  const full = days.filter((d) => d !== today);
  const total = full.reduce((a, d) => a + at(d), 0);
  const best = full.reduce<string | null>((b, d) => (b === null || at(d) > at(b) ? d : b), null);
  const top = Math.max(1, ...days.map(at));
  const W = 640;
  const H = 120;
  const gap = days.length > 60 ? 1 : 2;
  const bw = (W - gap * (days.length - 1)) / days.length;
  const shown = hover ?? yesterday;
  const ticks = [days[0], days[Math.floor((days.length - 1) / 2)], days[days.length - 1]].filter((d, i, a) => d && a.indexOf(d) === i);
  return (
    <div className={cn("grid gap-2 rounded-xl border bg-card p-3 sm:p-4", app && "ml-3 border-dashed sm:ml-6")} data-testid={app ? "app-signin-views" : "site-views"} data-site={app ? s.app?.host : s.host}>
      <p className="text-[15px] leading-snug text-foreground">
        <span className="font-semibold tabular-nums" data-testid="site-views-total">
          {total} {total === 1 ? "view" : "views"}
        </span>{" "}
        on{" "}
        <a href={url} target="_blank" rel="noreferrer" className="underline decoration-border underline-offset-4 hover:decoration-foreground">
          {label}
        </a>
        <span className="text-muted-foreground" data-testid="site-views-days">
          {" "}
          in {full.length} {full.length === 1 ? "day" : "days"} · {at(yesterday)} yesterday
          {best && at(best) > 0 ? ` · best ${at(best)} on ${dateOnly(best)}` : ""}
        </span>
      </p>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-28 w-full" role="img" aria-label={`${label}: views per day, ${dateOnly(days[0])} to today`} onMouseLeave={() => setHover(null)}>
        <line x1={0} x2={W} y1={H - 0.5} y2={H - 0.5} className="stroke-border" strokeWidth={1} />
        {days.map((d, i) => {
          const h = at(d) ? Math.max(2, (at(d) / top) * (H - 6)) : 0;
          return (
            <g key={d} onMouseEnter={() => setHover(d)} onClick={() => setHover(d)} data-testid="site-views-day" data-day={d} data-value={at(d)}>
              <rect x={i * (bw + gap)} y={0} width={bw} height={H} fill="transparent" />
              <rect
                x={i * (bw + gap)}
                y={H - h}
                width={bw}
                height={h}
                rx={Math.min(2, bw / 3)}
                className={cn(d === hover ? "fill-foreground" : d === yesterday ? "fill-emerald-700" : d === today ? "fill-foreground/15" : "fill-foreground/35")}
              />
            </g>
          );
        })}
      </svg>
      <div className="flex justify-between text-[11px] tabular-nums text-muted-foreground" aria-hidden="true">
        {ticks.map((d) => (
          <span key={d}>{d === today ? "Today" : dateOnly(d)}</span>
        ))}
      </div>
      <p className="text-xs tabular-nums text-foreground" data-testid="site-views-picked">
        <span className="font-semibold">{shown === today ? "Today so far" : shortDay(shown)}</span>: {at(shown)} {at(shown) === 1 ? "view" : "views"}
        <span className="text-muted-foreground"> · peak {top} a day</span>
      </p>
      <SiteSourcesList host={s.host} sources={sources} today={today} days={days} />
    </div>
  );
}

/**
 * The owner asked which post sent each site's visitors (29 Nov): under each site's chart, where its views came from over
 * the same days as the chart's total: each post first (its `?s=` id, named by its ledger row, linked to the live post),
 * then each site that sent visitors, then direct. Counts only.
 */
const SHOWN = 6;
const sumIn = (src: SiteSource, inRange: Set<string>) => src.days.reduce((a, [d, n]) => a + (inRange.has(d) ? n : 0), 0);

export function SiteSourcesList({ host, sources, today, days }: { host: string; sources: SiteSource[] | undefined; today: string; days: string[] }) {
  const [all, setAll] = useState(false);
  if (!sources) return null;
  const inRange = new Set(days.filter((d) => d !== today));
  const rows = sources.map((s) => ({ s, n: sumIn(s, inRange) })).filter((r) => r.n > 0);
  const posts = rows.filter((r) => r.s.kind === "post");
  const others = rows.filter((r) => r.s.kind !== "post");
  const total = rows.reduce((a, r) => a + r.n, 0);
  const fromPosts = posts.reduce((a, r) => a + r.n, 0);
  const top = Math.max(1, ...rows.map((r) => r.n));
  const shownPosts = all ? posts : posts.slice(0, SHOWN);
  const Row = ({ s, n }: { s: SiteSource; n: number }) => (
    <li className="relative flex items-start justify-between gap-3 py-1.5" data-testid="site-source" data-source={s.source} data-kind={s.kind} data-n={n}>
      <span aria-hidden="true" className={cn("absolute inset-y-1 left-0 rounded-sm", s.kind === "post" ? "bg-emerald-700/10" : "bg-foreground/5")} style={{ width: `${Math.max(2, (n / top) * 100)}%` }} />
      {(() => {
        const meta = s.kind === "post" && (
          <span className="block truncate text-[11px] text-muted-foreground">
            {[s.post?.channel, s.source, s.via?.length ? `through ${s.via.map((v) => v.host).join(", ")}` : ""].filter(Boolean).join(" · ")}
          </span>
        );
        // a post's link holds its title and its channel line, one tap target on a phone
        return s.kind === "post" && s.post?.link ? (
          <a href={s.post.link} target="_blank" rel="noreferrer" className="group relative block min-w-0 flex-1 leading-5" title={s.label}>
            <span className="block truncate text-[13px] text-foreground underline decoration-border underline-offset-4 group-hover:decoration-foreground">{s.label}</span>
            {meta}
          </a>
        ) : (
          <span className="relative block min-w-0 flex-1 leading-5">
            <span className="block truncate text-[13px] text-foreground" title={s.label}>
              {s.label}
            </span>
            {meta}
          </span>
        );
      })()}
      <span className="relative shrink-0 text-[13px] font-semibold leading-5 tabular-nums text-foreground">{n}</span>
    </li>
  );
  return (
    <div className="grid gap-1 border-t pt-2" id={`sources-${host}`} data-testid="site-sources" data-site={host}>
      <p className="text-xs text-foreground">
        <span className="font-semibold">Where they came from</span>
        <span className="text-muted-foreground">
          {total ? ` · ${fromPosts} of ${total} from ${posts.length} ${posts.length === 1 ? "post" : "posts"} of ours` : " · no views in these days"}
        </span>
      </p>
      {posts.length > 0 && (
        <ul className="grid" data-testid="site-sources-posts">
          {shownPosts.map((r) => (
            <Row key={r.s.source} {...r} />
          ))}
        </ul>
      )}
      {posts.length > SHOWN && (
        <button type="button" className="w-fit text-[11px] text-muted-foreground underline underline-offset-4 hover:text-foreground" onClick={() => setAll(!all)} data-testid="site-sources-more">
          {all ? "Show the top posts" : `Show all ${posts.length} posts`}
        </button>
      )}
      {others.length > 0 && (
        <ul className="grid border-t border-dashed" data-testid="site-sources-other">
          {others.map((r) => (
            <Row key={r.s.source} {...r} />
          ))}
        </ul>
      )}
    </div>
  );
}

const useSources = () => useQuery<SiteSourcesBody>(async () => api.getSiteSources(await worldId()), []);
const sourcesOf = (b: SiteSourcesBody | undefined, host: string) => (b?.shown ? b.sites.find((x) => x.host === host)?.sources ?? [] : undefined);

const FOOT = "Our own counter on each site and each app's sign-in page: one view per visitor and day, no cookie, crawlers and tests left out.";

/** a site's chart, then its app's sign-in page chart when the app counts one. */
function SiteAndApp({ s, today, days, sources }: { s: SiteCount; today: string; days: string[]; sources?: SiteSource[] }) {
  return (
    <>
      <SiteViewsChart s={s} today={today} days={days} sources={sources} />
      {s.app && <SiteViewsChart s={s} today={today} days={days} app />}
    </>
  );
}

/** a product's page: its own website's views with the range picker and a link to every site. */
export function ProductSiteViews({ name }: { name: string }) {
  const { data } = useQuery<SiteKpisBody>(async () => api.getSiteKpis(await worldId()), []);
  const { data: src } = useSources();
  const [range, setRange] = useRange();
  const sites = (data?.sites ?? []).filter((s) => s.name === name);
  if (!data?.today || !sites.length) return null;
  const days = rangeDays(range, data.today, firstDay(sites));
  return (
    <section className="grid gap-2" data-testid="product-site-views">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-foreground">Website views a day</h2>
        <RangePicker range={range} onPick={setRange} />
      </div>
      {sites.map((s) => (
        <SiteAndApp key={s.host} s={s} today={data.today!} days={days} sources={sourcesOf(src, s.host)} />
      ))}
      <p className="text-[11px] leading-snug text-muted-foreground/80">
        {FOOT}{" "}
        <Link to={`/${WEBSITE_VIEWS_PATH}?range=${range}`} className="underline underline-offset-4" data-testid="product-site-views-all">
          Every site's views
        </Link>
      </p>
    </section>
  );
}

/** /website-views: every product website, one chart each, one range for all, from the menu's Tools. */
export function WebsiteViewsPage() {
  const { data, error, loading } = useQuery<SiteKpisBody>(async () => api.getSiteKpis(await worldId()), []);
  const { data: src } = useSources();
  const [range, setRange] = useRange();
  const sites = data?.sites ?? [];
  const today = data?.today;
  const days = today ? rangeDays(range, today, firstDay(sites)) : [];
  const at = (s: SiteCount, d: string) => s.visits.find((p) => p.date === d)?.value ?? 0;
  const total = today ? sites.reduce((a, s) => a + days.filter((d) => d !== today).reduce((b, d) => b + at(s, d), 0), 0) : 0;
  const yesterday = today ? sites.reduce((a, s) => a + at(s, dayBack(today, 1)), 0) : 0;
  const signins = today ? sites.reduce((a, s) => a + (s.app?.views.find((p) => p.date === dayBack(today, 1))?.value ?? 0), 0) : 0;
  const inRange = new Set(days.filter((d) => d !== today));
  const fromPosts = src?.shown ? src.sites.flatMap((x) => x.sources.filter((v) => v.kind === "post")).reduce((a, v) => a + sumIn(v, inRange), 0) : null;
  return (
    <div className="mx-auto grid w-full min-w-0 max-w-3xl gap-3" data-testid="website-views-page">
      <header className="grid gap-1 rounded-xl border bg-card p-3 shadow-sm sm:p-4" data-testid="website-views-answer">
        <h1 className="text-xl font-semibold tracking-tight sm:text-3xl">Website views</h1>
        <p className="text-[15px] font-semibold leading-snug text-foreground" data-testid="website-views-line">
          {today
            ? `${yesterday} ${yesterday === 1 ? "view" : "views"} yesterday on every product website, ${total} in the range below${fromPosts !== null ? `, ${fromPosts} of them from our posts` : ""}${sites.some((s) => s.app) ? `, and ${signins} yesterday on the apps' sign-in pages` : ""}.`
            : "Every product website's views per day."}
        </p>
      </header>
      {loading && !data && <div className="text-sm text-muted-foreground">Reading the counter…</div>}
      {error && <div className="text-sm text-destructive">Could not read the counter: {error.message}</div>}
      {today && (
        <>
          <RangePicker range={range} onPick={setRange} />
          {sites.map((s) => (
            <SiteAndApp key={s.host} s={s} today={today} days={days} sources={sourcesOf(src, s.host)} />
          ))}
          <p className="text-[11px] leading-snug text-muted-foreground/80">{FOOT} Where they came from: the post a link carried first, then the site, then direct.</p>
        </>
      )}
    </div>
  );
}
