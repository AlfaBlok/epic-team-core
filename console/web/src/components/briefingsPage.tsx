import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "@/api";
import type { ApiClient } from "@/api/client";
import type { ScorecardNode } from "@/api/pursuit-types";
import type { TeamCard } from "@/api/teamcard-types";
import { Button } from "@/components/ui/button";
import { PHONE_TAP } from "@/components/common";
import { FoldChevron } from "@/components/foldChevron";
import { sidebarObjectives, useGoalSets } from "@/components/goalRing";
import { DailyBriefingSwitch } from "@/components/objectiveSwitch";
import { usePursuits } from "@/components/pursuits";
import { TeamDigestCard, TREND_WORD, useTeamCards } from "@/components/teamCards";
import { mutate, useQuery } from "@/lib/data";
import { lazyPage } from "@/lib/lazyPage";
import { keptPart, loadCampaignHome } from "@/lib/sidebarScripts";
import { scorecardHref } from "@/lib/scorecards";
import { useSkin } from "@/lib/skin";
import { fullName } from "@/voice/whoAnswers";

/**
 * Briefings, a section in the menu of both apps (his note e-b2cd17, 29 Nov 13:49Z: "We need briefings to have an
 * entry there ... a briefings section ... in the inbox, we shouldn't have the briefing ... when we have an objective, we can
 * turn on the briefing for it ... the person can ask for something special, and the system should be able to learn it").
 *
 *   each objective of the sidebar  ──▶  its briefing switch (docs/pursuits.json `briefing`, the same one its page has)
 *                                  ──▶  its newest digest (docs/inbox/cards.json, kind digest: no longer on the inbox)
 *                                  ──▶  his special asks (docs/his-words.json `briefingAsks`, the Chat chapter):
 *                                       POST /api/briefing/answer {ask: true}; scripts/objective_briefing.py reads them
 *                                       and every next briefing of that objective carries them
 *   the 06:00 and 18:00 briefings  ──▶  the pictures he got on WhatsApp (they left Home's objectives screen)
 *   Brief me now                   ──▶  the walk through his objectives one by one (?briefing=1)
 */

const BriefingSlot = lazyPage(() => import("@/components/briefing"), "BriefingSlot", null);
const LastBriefings = lazyPage(() => import("@/components/lastBriefings"), "LastBriefings", null);
const SocialBriefingNodes = keptPart(loadCampaignHome, "SocialBriefingNodes");

type Asks = Awaited<ReturnType<ApiClient["listBriefingAsks"]>>["asks"];

/** the newest digest of each objective, open or answered. */
export function newestDigests(open: TeamCard[] = [], answered: TeamCard[] = []): Map<string, TeamCard> {
  const out = new Map<string, TeamCard>();
  for (const c of [...open, ...answered]) {
    if (c.kind !== "digest" || !c.scorecard) continue;
    const had = out.get(c.scorecard);
    if (!had || (c.at ?? "") > (had.at ?? "")) out.set(c.scorecard, c);
  }
  return out;
}

/** "29 Nov" from an ISO time. */
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

function AskBox({ id, name, onSaved }: { id: string; name: string; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [words, setWords] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)} className={`justify-self-start text-xs text-foreground underline decoration-foreground/30 underline-offset-[3px] ${PHONE_TAP}`} data-testid="briefing-ask-open">
        Ask for something special in this briefing
      </button>
    );
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await mutate(() => api.briefingAnswer({ kind: "objective", id, name, words: words.trim(), ask: true }), "inbox");
      setWords("");
      setOpen(false);
      onSaved();
    } catch (e) {
      setError(`Not saved: ${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="grid gap-2" data-testid="briefing-ask-box">
      <textarea
        value={words}
        onChange={(e) => setWords(e.target.value)}
        rows={2}
        aria-label={`Your special ask for the briefing of ${name}`}
        placeholder="For example: always start with the tester count"
        className="w-full min-w-0 rounded-md border bg-background px-3 py-2 text-base md:text-sm"
        data-testid="briefing-ask-words"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={saving || !words.trim()} onClick={() => void save()} data-testid="briefing-ask-save">
          {saving ? "Saving…" : "Keep this ask"}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
        {error && (
          <span className="text-xs text-destructive" role="alert">
            {error}
          </span>
        )}
      </div>
    </div>
  );
}

function ObjectiveBriefing({ n, digest, asks, onSaved }: { n: ScorecardNode; digest?: TeamCard; asks: Asks[string]; onSaved: () => void }) {
  const [read, setRead] = useState(false);
  const name = fullName(n.name);
  return (
    <li className="grid min-w-0 gap-2 border-b py-3 last:border-b-0" data-testid="briefing-objective" data-set={n.id}>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <Link to={scorecardHref(n.id)} className="min-w-0 text-sm font-medium leading-snug text-foreground [overflow-wrap:anywhere]">
          {name}
        </Link>
        <DailyBriefingSwitch id={n.id} />
      </div>
      {digest?.digest && (
        <div className="grid min-w-0 gap-1.5">
          <button type="button" onClick={() => setRead(!read)} aria-expanded={read} className={`flex min-w-0 items-baseline gap-1.5 text-left text-xs text-muted-foreground ${PHONE_TAP}`} data-testid="briefing-digest-toggle">
            <FoldChevron open={read} />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              Digest of {day(digest.at)} · {TREND_WORD[digest.digest.trend]}
            </span>
          </button>
          {read && <TeamDigestCard card={digest} />}
        </div>
      )}
      {asks.length > 0 && (
        <ul className="grid gap-1 text-xs text-foreground" data-testid="briefing-asks">
          {asks.map((a) => (
            <li key={a.said} className="[overflow-wrap:anywhere]">
              <span className="text-muted-foreground">You asked, {day(a.said)}:</span> “{a.words}”
              {/* what its manager learned for the picture (its next briefing learns it once) */}
              <span className="block text-muted-foreground" data-testid="briefing-ask-picture">
                {!a.picture ? "Its next briefing works out whether the picture changes." : a.picture.redraw ? `The picture now shows: ${a.picture.title || a.picture.why}` : "The picture stays as it is: the words answer it."}
              </span>
            </li>
          ))}
        </ul>
      )}
      <AskBox id={n.id} name={name} onSaved={onSaved} />
    </li>
  );
}

/** the objectives' list: one line each, in the sidebar's order. */
export function BriefingsList({ nodes, kind }: { nodes: ScorecardNode[]; kind: "objective" | "campaign" }) {
  const cards = useTeamCards();
  const asks = useQuery(() => api.listBriefingAsks(), [], { tag: "inbox" });
  const pursuits = usePursuits();
  const digests = newestDigests(cards.data?.open, cards.data?.answered);
  const ids = new Set((pursuits.data?.pursuits ?? []).map((p) => p.id));
  const on = (pursuits.data?.pursuits ?? []).filter((p) => p.briefing && nodes.some((n) => n.id === p.id)).length;
  const objectives = nodes.filter((n) => ids.has(n.id));
  return (
    <>
      <p className="text-sm text-muted-foreground" data-testid="briefings-answer">
        {pursuits.data ? `${on} of ${objectives.length} objectives send you a briefing at 06:00 and 18:00. Switch one on or off, or ask for something special.` : "Reading your objectives…"}
      </p>
      <BriefingSlot nodes={nodes} kind={kind} />
      {objectives.length > 0 && (
        <section className="grid min-w-0 gap-1" aria-label="Your objectives' briefings">
          <h2 className="text-sm font-semibold">Your objectives</h2>
          <ol className="grid min-w-0 rounded-lg border bg-card px-3" data-testid="briefings-objectives">
            {objectives.map((n) => (
              <ObjectiveBriefing key={n.id} n={n} digest={digests.get(n.id)} asks={asks.data?.asks[n.id] ?? []} onSaved={() => undefined} />
            ))}
          </ol>
        </section>
      )}
    </>
  );
}

function TeamBriefings() {
  const sets = useGoalSets();
  if (!sets.data && !sets.error) return <p className="text-sm text-muted-foreground">Reading your objectives…</p>;
  return <BriefingsList nodes={sidebarObjectives(sets.data?.nodes)} kind="objective" />;
}

/** the page: /briefings, in the menu of both apps. */
export function BriefingsPage() {
  const social = !!useSkin().campaigns;
  return (
    <div className="mx-auto grid w-full min-w-0 max-w-3xl gap-4" data-testid="briefings-page">
      <h1 className="text-xl font-semibold tracking-tight">Briefings</h1>
      {social ? <SocialBriefingNodes /> : <TeamBriefings />}
      {/* the 06:00 and 18:00 pictures on his WhatsApp: the home world sends them (asks and switches save in mutate's "inbox" refresh) */}
      {!social && (
        <section className="grid min-w-0 gap-2" aria-label="Morning and evening briefings">
          <h2 className="text-sm font-semibold">Morning and evening</h2>
          <LastBriefings delayMs={0} />
        </section>
      )}
    </div>
  );
}
