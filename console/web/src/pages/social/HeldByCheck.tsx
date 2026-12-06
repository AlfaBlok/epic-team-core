import { useState } from "react";
import { api } from "@/api";
import type { HeldItem } from "@/api/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PHONE_TAP } from "@/components/common";
import { useQuery } from "@/lib/data";
import { cn } from "@/lib/utils";

/**
 * The items the pre-send check (a cheap model that reads every post and reply before it goes out) held,
 * on the Pipeline board where the owner looks at posts, instead of only in the Team Browser's
 * outbox list. Each shows its words, channel and account, the check's reason (it quotes the wrong words), when, and the
 * one action the outbox has: Release (the same words then pass the check and the team sends them again). To change the
 * words instead, the owner gives feedback on the draft: new words are checked again. Read from the Team Browsers the world posts through
 * (GET /api/social/held); no store of its own. Nothing held: nothing shows.
 * `campaign`: a campaign's own Pipeline tab shows only its items (and ones that name no campaign).
 */
export function HeldByCheck({ campaign }: { campaign?: string | null }) {
  const q = useQuery(() => api.listHeld(), []);
  const [gone, setGone] = useState<Set<string>>(new Set());
  const items = (q.data ?? []).filter((h) => !gone.has(`${h.world}:${h.id}`) && (!campaign || !h.campaign || h.campaign === campaign));
  if (!items.length) return null;
  return (
    <section data-testid="held-by-check" aria-label="Held by the check" className="mb-3 rounded-md border border-amber-500/40 bg-amber-500/5 px-3 py-2">
      {/* the focus link (?focus=held) lands on the heading: the whole box is taller than a phone screen */}
      <div id="held" className="flex flex-wrap items-baseline gap-x-2">
        <h2 className="text-sm font-semibold">Held by the check · {items.length}</h2>
        <span className="text-xs text-muted-foreground">Read before sending, held for the reason shown. Nothing of these went out.</span>
      </div>
      <ul className="mt-2 grid gap-2">
        {items.map((h) => (
          <HeldRow key={`${h.world}:${h.id}`} h={h} onReleased={() => setGone((s) => new Set(s).add(`${h.world}:${h.id}`))} />
        ))}
      </ul>
    </section>
  );
}

const SITE: Record<string, string> = { x: "X", reddit: "Reddit", linkedin: "LinkedIn", tiktok: "TikTok", youtube: "YouTube", instagram: "Instagram", facebook: "Facebook" };
const KIND: Record<string, string> = { wrong_product: "Wrong product", wrong_account: "Wrong account", wrong_fact: "Wrong fact", reply_link: "Link in a reply", off_campaign: "Off campaign", private_name: "Names a person", unclear: "A stranger cannot follow" };

/** "post" / "reply" / "message" from the act name (social_post, x_reply, reddit_dm_reply …). */
export const heldWhat = (action: string) => (/dm|message/.test(action) ? "Message" : /reply|comment/.test(action) ? "Reply" : "Post");

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)} UTC`;
};

function HeldRow({ h, onReleased }: { h: HeldItem; onReleased: () => void }) {
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const release = async () => {
    setBusy(true);
    setErr(undefined);
    try {
      await api.releaseHeld(h.world, h.id);
      onReleased();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="rounded border bg-background px-3 py-2 text-sm" data-testid="held-item" data-focus={`held-${h.id}`}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">
          {heldWhat(h.action)} on {SITE[h.site] ?? h.site}
        </span>
        <span>{h.account}</span>
        {h.campaign && <span>· {h.campaign}</span>}
        <span>· {when(h.at)}</span>
        {h.test && <Badge variant="outline">Test</Badge>}
      </div>
      {h.title && <div className="mt-1 font-medium">{h.title}</div>}
      <p className="mt-1 whitespace-pre-wrap break-words">{h.text || "(no words kept)"}</p>
      <p className="mt-1 text-xs" data-testid="held-reason">
        <span className="font-medium">{KIND[h.kind ?? ""] ?? "Held"}:</span> {h.reason}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {!sure ? (
          <Button size="sm" variant="outline" className={PHONE_TAP} onClick={() => setSure(true)}>
            Release
          </Button>
        ) : (
          <>
            <span className="text-xs">Send these words as they are?</span>
            <Button size="sm" className={PHONE_TAP} disabled={busy} onClick={release}>
              {busy ? "Releasing…" : "Yes, release"}
            </Button>
            <Button size="sm" variant="ghost" className={PHONE_TAP} disabled={busy} onClick={() => setSure(false)}>
              Keep held
            </Button>
          </>
        )}
        <span className={cn("text-xs text-muted-foreground", sure && "basis-full")}>Or give feedback on the draft: new words are checked again.</span>
      </div>
      {err && (
        <p role="alert" className="mt-1 text-xs text-destructive">
          {err}
        </p>
      )}
    </li>
  );
}
