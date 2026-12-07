import { useEffect, useRef, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import type { AuthSite } from "@/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { bookmarkletHref, patternFromInput, readPending, writePending, type PendingSite } from "@/lib/sendToTeam";

const plain = (pattern: string) => pattern.replace(/^\*\./, "");

/**
 * the "Send to team" bookmark. React would rewrite a javascript: href, so it is set on the element itself; clicking it
 * here does nothing (it only works on the site, from the bookmarks bar).
 */
export function SendToTeamLink() {
  const ref = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    ref.current?.setAttribute("href", bookmarkletHref(window.location.origin));
  }, []);
  return (
    <a
      ref={ref}
      data-testid="send-to-team"
      title="Drag me to your bookmarks bar"
      onClick={(e) => e.preventDefault()}
      className="inline-flex h-8 cursor-grab items-center rounded-md border border-foreground/70 bg-card px-3 text-sm font-medium text-foreground no-underline"
    >
      Send to team
    </a>
  );
}

/**
 * the Add site box. He types a site (leboncoin.fr, leboncoin.*), it waits here until he taps Send to team on
 * that site in his own browser; then its row shows in the list with the cookies the team now reads with.
 */
export function AddSite({ sites }: { sites?: AuthSite[] }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState<PendingSite[]>(() => readPending());

  // a waiting site leaves once its row arrives (synced after it was added)
  useEffect(() => {
    if (!sites) return;
    const left = pending.filter((p) => !sites.some((s) => s.pattern === p.pattern && s.syncedAt >= p.addedAt));
    if (left.length !== pending.length) {
      setPending(left);
      writePending(left);
    }
  }, [sites, pending]);

  const add = (e: FormEvent) => {
    e.preventDefault();
    const r = patternFromInput(text);
    if ("error" in r) return setError(r.error);
    setError(undefined);
    const next = [{ pattern: r.pattern, addedAt: new Date().toISOString() }, ...pending.filter((p) => p.pattern !== r.pattern)];
    setPending(next);
    writePending(next);
    setText("");
  };
  const drop = (pattern: string) => {
    const next = pending.filter((p) => p.pattern !== pattern);
    setPending(next);
    writePending(next);
  };

  return (
    <section className="mb-4 rounded-md border px-3 py-3 text-sm" data-testid="add-site" id="add-site">
      <form onSubmit={add} className="flex flex-wrap items-center gap-2">
        <label htmlFor="add-site-input" className="font-medium">
          Add a site
        </label>
        <Input
          id="add-site-input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="leboncoin.fr or leboncoin.*"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          className="h-9 min-w-0 flex-1 basis-48"
        />
        <Button type="submit" size="sm">
          Add
        </Button>
      </form>
      {error && (
        <p className="mt-2 text-destructive" role="alert">
          {error}
        </p>
      )}
      {pending.length > 0 && (
        <ul className="mt-3 grid gap-2" data-testid="pending-sites">
          {pending.map((p) => (
            <li key={p.pattern} className="rounded-md border border-dashed p-3" data-testid={`pending-${p.pattern}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <span className="font-mono font-medium">{p.pattern}</span>{" "}
                  <span className="text-muted-foreground">waiting for your browser</span>
                </div>
                <Button size="sm" variant="ghost" aria-label={`Remove ${p.pattern}`} onClick={() => drop(p.pattern)}>
                  <X />
                </Button>
              </div>
              <ol className="mt-2 grid list-decimal gap-2 pl-5">
                <li>
                  Once, on your laptop: drag <SendToTeamLink /> to your bookmarks bar.
                </li>
                <li>
                  Open {plain(p.pattern).replace(/\.\*$/, "")} in that browser and tap <span className="font-medium">Send to team</span> there.
                  It shows here in a few seconds.
                </li>
              </ol>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
