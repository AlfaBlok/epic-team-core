import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { sidebarObjectives, useGoalSets } from "@/components/goalRing";
import { keptPart, loadCampaignHome } from "@/lib/sidebarScripts";
import { scorecardHref } from "@/lib/scorecards";
import { useSkin } from "@/lib/skin";
import { cn } from "@/lib/utils";
import { fullName, shortName, TEAM_DESK_MANAGER, type CallKind } from "./whoAnswers";
import type { ScorecardNode } from "@/api/pursuit-types";

/**
 * His phone directory, a page in the menu of both apps (his note e-b2cd17, 29 Nov 13:49Z: "the phone directory to
 * have an entry there"). It lists exactly the two kinds of people he can call (his note vn_812a5e3d, 12:10Z: "I have the
 * team desk manager, and I have the objective manager"; root L-102): the Team desk manager first, then one objective
 * manager per objective of the app's sidebar, in the sidebar's order (one list: sidebarObjectives, or the social skin's
 * useCampaignHome). Each Call opens the same call its own page starts (?call=1), never a new kind of call:
 *
 *   Team desk manager      ──▶  /chat?call=1                  (the Team desk chat's one Call)
 *   <objective> manager    ──▶  /sets/<id>?call=1             (the objective page's one Call)
 *                               /milestones/<id>?tab=chat&call=1  (a social campaign's chat)
 *
 * Every Call carries data-call-to (desk | objective); scripts/sidebar_edge_check.mjs --calls reads this page too and fails
 * on any other kind, a second Team desk line or an objective missing.
 */
export type DirectoryEntry = { key: string; title: string; who: string; about?: string; light?: string; href: string; to: Exclude<CallKind, "other"> };

const withCall = (href: string) => `${href}${href.includes("?") ? "&" : "?"}call=1`;

/** the first line: the Team desk manager, in the app he is in (a relative link: it never opens the other app). */
export const DESK_ENTRY: DirectoryEntry = { key: "team-desk", title: TEAM_DESK_MANAGER, who: TEAM_DESK_MANAGER, about: "All your objectives, your words to the Team desk", href: "/chat?call=1", to: "desk" };

/** one line per sidebar entry, in the sidebar's order, opening the page the sidebar entry opens with its call starting. */
export function sidebarEntries(nodes: ScorecardNode[], hrefOf: (id: string) => string): DirectoryEntry[] {
  return nodes.map((n) => ({
    key: n.id,
    title: fullName(n.name),
    who: `${shortName(n.name)} manager`,
    about: n.total ? `${n.greens} of ${n.total} key results green` : "No key results yet",
    ...(n.state ? { light: n.state } : {}),
    href: withCall(hrefOf(n.id)),
    to: "objective" as const,
  }));
}

/** the console skin's lines: the Team desk manager, then its sidebar list (sidebarObjectives), every entry it shows. */
export function objectiveEntries(nodes: ScorecardNode[] | undefined): DirectoryEntry[] {
  return [DESK_ENTRY, ...sidebarEntries(sidebarObjectives(nodes), scorecardHref)];
}

/** the social skin's sidebar link for one of its entries: its objective page, or a campaign's chat tab. */
export const socialHref = (configured: boolean) => (id: string) => (configured ? scorecardHref(id) : `/milestones/${encodeURIComponent(id)}?tab=chat`);

const DOT: Record<string, string> = { green: "bg-emerald-600", amber: "bg-amber-500", red: "bg-red-600" };

export function DirectoryList({ entries, canCall }: { entries: DirectoryEntry[]; canCall: boolean }) {
  return (
    <ol className="grid gap-1.5" data-testid="directory-list">
      {entries.map((e) => (
        <li key={e.key} className="flex min-w-0 items-center gap-3 rounded-lg border bg-card px-3 py-2.5" data-testid="directory-entry" data-set={e.key} data-to={e.to}>
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium leading-snug text-foreground [overflow-wrap:anywhere]" data-testid="directory-title">
              {e.light && <span aria-hidden className={cn("inline-block size-2 shrink-0 rounded-full", DOT[e.light] ?? "bg-muted-foreground/40")} />}
              {e.title}
            </span>
            <span className="text-xs leading-snug text-muted-foreground [overflow-wrap:anywhere]" data-testid="directory-who">
              {e.to === "objective" ? `${e.who} · ` : ""}
              {e.about}
            </span>
          </span>
          {canCall && (
            <Button asChild size="sm" className="h-11 shrink-0 gap-1.5 rounded-full bg-emerald-600 px-4 text-white hover:bg-emerald-700" data-testid="directory-call">
              <Link to={e.href} aria-label={`Call the ${e.who}`} data-call-to={e.to}>
                <Phone className="h-4 w-4" /> Call
              </Link>
            </Button>
          )}
        </li>
      ))}
    </ol>
  );
}

export function DirectoryBody({ entries, canCall }: { entries: DirectoryEntry[]; canCall: boolean }) {
  const objectives = entries.filter((e) => e.to === "objective").length;
  return (
    <>
      <p className="text-sm text-muted-foreground" data-testid="directory-count">
        {canCall
          ? `Two kinds of people to call: your ${TEAM_DESK_MANAGER}, and the manager of each of your ${objectives} ${objectives === 1 ? "objective" : "objectives"}.`
          : "Calls are not switched on in this workspace."}
      </p>
      <DirectoryList entries={entries} canCall={canCall} />
    </>
  );
}

function TeamDirectory({ canCall }: { canCall: boolean }) {
  const sets = useGoalSets();
  if (!sets.data && !sets.error) return <p className="text-sm text-muted-foreground">Reading your objectives…</p>;
  return <DirectoryBody entries={objectiveEntries(sets.data?.nodes)} canCall={canCall} />;
}

// the social skin's lines come with the social sidebar's own script (components/campaignHome SocialDirectory)
const SocialDirectory = keptPart(loadCampaignHome, "SocialDirectory");

/** whether calls can start here (the Team desk manager's state): no Call button where they cannot. */
function useCanCall(): boolean {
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
  return can;
}

/** the page: /directory, in the menu of both apps. */
export function PhoneDirectoryPage() {
  const social = !!useSkin().campaigns;
  const canCall = useCanCall();
  return (
    <div className="mx-auto grid w-full min-w-0 max-w-2xl gap-3" data-testid="directory-page">
      <h1 className="text-xl font-semibold tracking-tight">Phone directory</h1>
      {social ? <SocialDirectory canCall={canCall} /> : <TeamDirectory canCall={canCall} />}
    </div>
  );
}
