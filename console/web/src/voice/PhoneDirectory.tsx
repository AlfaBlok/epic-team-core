import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { BookUser, Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { sidebarObjectives, useGoalSets } from "@/components/goalRing";
import { keptPart, loadCampaignHome } from "@/lib/sidebarScripts";
import { scorecardHref } from "@/lib/scorecards";
import { useSkin } from "@/lib/skin";
import { cn } from "@/lib/utils";
import { fullName, shortName, TEAM_DESK_PARTNER } from "./whoAnswers";
import type { ScorecardNode } from "@/api/pursuit-types";

/**
 * His phone directory (the owner, 28 Nov: "a phone directory on the top left-hand side. And when I press it, I
 * just get all the people that I can call"). One button at the top left of the top bar, in both apps, and beside it the
 * phone that calls his Team desk partner (TopCall).
 *
 * The directory is the sidebar, line for line (the owner asked why a directory did not match its own
 * objectives): one source, the list the app's sidebar draws, one
 * manager per sidebar entry, nothing else.
 *
 *   console sidebar     sidebarObjectives(GET /api/scorecards)      ──▶  same list  ──▶  /sets/<id>?call=1
 *   social sidebar      useCampaignHome() (objectives whose `apps`   ──▶  same list  ──▶  /sets/<id>?call=1
 *                       name the app; else its campaigns)                                 (/milestones/<id>?tab=chat&call=1)
 *   top bar phone       the Team desk partner                       ──▶  /chat?call=partner
 *
 * One tap opens that entry's own page with its call starting (the same call routes and call bar as its own Call button),
 * prepared on its own status and our proposal (server voice/prepared.ts). Shown only where calls can start.
 * scripts/sidebar_edge_check.mjs `--directory` fails on any difference between the two, in both apps.
 */
export type DirectoryEntry = { key: string; title: string; who: string; about?: string; light?: string; href: string };

/** the Team desk partner: the phone at the top of both apps, never a line of the directory. */
export const TEAM_DESK_HREF = "/chat?call=partner";

const withCall = (href: string) => `${href}${href.includes("?") ? "&" : "?"}call=1`;
const managerOf = (name: string) => `${shortName(name)} manager`;

/** one directory line per sidebar entry, in the sidebar's order, opening the page the sidebar entry opens. */
export function sidebarEntries(nodes: ScorecardNode[], hrefOf: (id: string) => string): DirectoryEntry[] {
  return nodes.map((n) => ({
    key: n.id,
    title: fullName(n.name),
    who: managerOf(n.name),
    about: n.total ? `${n.greens} of ${n.total} key results green` : "No key results yet",
    ...(n.state ? { light: n.state } : {}),
    href: withCall(hrefOf(n.id)),
  }));
}

/** the console skin's directory: the console skin's sidebar list (sidebarObjectives), every entry it shows. */
export function objectiveEntries(nodes: ScorecardNode[] | undefined): DirectoryEntry[] {
  return sidebarEntries(sidebarObjectives(nodes), scorecardHref);
}

/** the social skin's sidebar link for one of its entries: its objective page, or a campaign's chat tab. */
export const socialHref = (configured: boolean) => (id: string) => (configured ? scorecardHref(id) : `/milestones/${encodeURIComponent(id)}?tab=chat`);

const DOT: Record<string, string> = { green: "bg-emerald-600", amber: "bg-amber-500", red: "bg-red-600" };

export function DirectoryList({ entries, onPick }: { entries: DirectoryEntry[]; onPick?: () => void }) {
  return (
    <ol className="grid gap-1.5" data-testid="directory-list">
      {entries.map((e) => (
        <li key={e.key} className="flex min-w-0 items-center gap-3 rounded-lg border bg-card px-3 py-2" data-testid="directory-entry" data-set={e.key}>
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium leading-snug text-foreground [overflow-wrap:anywhere]" data-testid="directory-title">
              {e.light && <span aria-hidden className={cn("inline-block size-2 shrink-0 rounded-full", DOT[e.light] ?? "bg-muted-foreground/40")} />}
              {e.title}
            </span>
            <span className="text-xs leading-snug text-muted-foreground [overflow-wrap:anywhere]" data-testid="directory-who">
              {e.who}
              {e.about ? ` · ${e.about}` : ""}
            </span>
          </span>
          <Button asChild size="sm" className="h-11 shrink-0 gap-1.5 rounded-full bg-emerald-600 px-4 text-white hover:bg-emerald-700" data-testid="directory-call">
            <Link to={e.href} onClick={onPick} aria-label={`Call the ${e.who}`}>
              <Phone className="h-4 w-4" /> Call
            </Link>
          </Button>
        </li>
      ))}
    </ol>
  );
}

/**
 * the phone at the top (the owner, 28 Nov, ^e-ce8227: "You need a phone button at the objective level. You need a phone
 * button at the overall level. One opens up with the context of the team desk"): one tap calls his Team desk partner, in
 * the app he is in (a relative link: it never opens the other app, 28 Nov). Each objective's page has its own Call.
 */
export function TopCall() {
  return (
    <Button asChild variant="ghost" size="icon" className="shrink-0 text-emerald-700 dark:text-emerald-400" data-testid="topbar-call">
      <Link to={TEAM_DESK_HREF} aria-label={`Call your ${TEAM_DESK_PARTNER}`} title={`Call your ${TEAM_DESK_PARTNER}`}>
        <Phone className="h-5 w-5" />
      </Link>
    </Button>
  );
}

/** the sheet's words and its lines. */
export function DirectoryBody({ entries, onPick }: { entries: DirectoryEntry[]; onPick?: () => void }) {
  return (
    <>
      <p className="text-xs text-muted-foreground" data-testid="directory-count">
        {entries.length} {entries.length === 1 ? "call" : "calls"}, one for each objective in your sidebar. The phone at the top calls your {TEAM_DESK_PARTNER}.
      </p>
      <DirectoryList entries={entries} onPick={onPick} />
    </>
  );
}

function TeamDirectory({ onPick }: { onPick?: () => void }) {
  const sets = useGoalSets();
  return <DirectoryBody entries={objectiveEntries(sets.data?.nodes)} onPick={onPick} />;
}

// the social skin's lines come with the social sidebar's own script (components/campaignHome SocialDirectory)
const SocialDirectory = keptPart(loadCampaignHome, "SocialDirectory");

/** the button at the top left and its sheet, and the phone beside it (both only where calls can start, both apps). */
export function PhoneDirectory() {
  const [open, setOpen] = useState(false);
  const [can, setCan] = useState(false);
  useEffect(() => {
    let live = true;
    void fetch("/api/voice/coach/state")
      .then((r) => (r.ok ? r.json() : undefined))
      .then((s: { available?: boolean } | undefined) => live && setCan(!!s?.available))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  const social = !!useSkin().campaigns;
  if (!can) return null;
  return (
    <>
      <Button variant="ghost" size="icon" className="shrink-0" aria-label="Phone directory: everyone you can call" title="Phone directory" onClick={() => setOpen(true)} data-testid="topbar-directory">
        <BookUser className="h-5 w-5" />
      </Button>
      <TopCall />
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent className="flex w-[26rem] max-w-[100vw] flex-col gap-3 overflow-y-auto px-3 pt-[calc(env(safe-area-inset-top)+1rem)]" data-testid="directory-sheet" aria-describedby={undefined}>
          <div className="grid gap-0.5 pr-8">
            <SheetTitle className="text-base font-semibold">Phone directory</SheetTitle>
          </div>
          {open && (social ? <SocialDirectory onPick={() => setOpen(false)} /> : <TeamDirectory onPick={() => setOpen(false)} />)}
        </SheetContent>
      </Sheet>
    </>
  );
}
