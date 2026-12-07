import { useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { Check, Copy, RefreshCw, X } from "lucide-react";
import { api, type AuthSite, type AuthSync } from "@/api";
import { invalidate } from "@/lib/data";
import { detectBrowser } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { patternFromInput, readPending, writePending, type PendingSite } from "@/lib/addSite";

const POLL_MS = 2000;

/**
 * The copy-paste rule's named exception, on his own words (his card note, 7 Dec 13:20Z: "This was supposed to be
 * like a CLI thing that I run"): his own one-line Mac command, strictly the command, in a copy box. It lives only here,
 * on Browser auth's Add a site box; cards, asks and steps pages still never show it .
 */
export const SYNC_COMMAND_EXCEPTION = "sync-browser-auth";

function CopyCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked (plain http): the text is selectable */
    }
  };
  return (
    <div className="flex items-stretch gap-2">
      <code
        className="min-w-0 flex-1 select-all break-all rounded-md border bg-muted px-3 py-2 font-mono text-xs"
        data-testid="sync-command"
        data-owner-command={SYNC_COMMAND_EXCEPTION}
        data-runs-on="On your Mac, in the Terminal app"
        data-tested-in="zsh and bash"
      >
        {command}
      </code>
      <Button type="button" variant="outline" size="sm" className="h-auto" onClick={copy} aria-label="Copy command">
        {copied ? <Check /> : <Copy />} {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}

const browserHere = () => detectBrowser(navigator.userAgent, !!(navigator as Navigator & { brave?: unknown }).brave);

/** one waiting site: its one-line command, then the sync's result once his Mac has run it. */
function PendingRow({ site, onToken, onDrop }: { site: PendingSite; onToken: (token: string) => void; onDrop: () => void }) {
  const [sync, setSync] = useState<AuthSync>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const fresh = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const s = await api.startAuthSync({ patterns: [site.pattern], browser: browserHere() });
      setSync(s);
      onToken(s.token);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // no token yet (just added, or an older entry): make its one-time command
  useEffect(() => {
    if (!site.token) void fresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [site.token]);

  // poll the token until his Mac has synced it, or it expired
  useEffect(() => {
    if (!site.token) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const s = await api.getAuthSync(site.token!);
        if (!alive) return;
        setSync(s);
        if (s.status === "synced") return invalidate();
        if (s.status === "expired") return;
      } catch {
        if (!alive) return;
        setSync((prev) => (prev ? { ...prev, status: "expired" } : prev));
        return;
      }
      timer = setTimeout(tick, POLL_MS);
    };
    void tick();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [site.token]);

  const result = sync?.status === "synced" ? sync.result : undefined;
  const count = result?.sites.reduce((n, s) => n + s.cookieCount, 0) ?? 0;

  return (
    <li className="rounded-md border border-dashed p-3" data-testid={`pending-${site.pattern}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <span className="font-mono font-medium">{site.pattern}</span>{" "}
          <span className="text-muted-foreground">
            {result ? (count > 0 ? `synced, ${count} cookies` : "synced, but no cookies found in that browser") : "waiting for your Mac"}
          </span>
        </div>
        <Button size="sm" variant="ghost" aria-label={`Remove ${site.pattern}`} onClick={onDrop}>
          <X />
        </Button>
      </div>
      {!result && sync?.command && sync.status !== "expired" && (
        <div className="mt-3 grid gap-1.5">
          <span className="text-base font-semibold">On your Mac, in the Terminal app</span>
          <span className="font-medium">Paste this one command and press Return</span>
          <CopyCommand command={sync.command} />
          <span className="text-xs text-muted-foreground">
            Open this page in the browser where you are signed in to the site first. macOS asks once for the browser's
            Safe Storage key: choose Always Allow. It shows here when it is done.
          </span>
          {sync.status === "error" && <span className="text-destructive">Your Mac said: {sync.error}. Run the command again.</span>}
        </div>
      )}
      {!result && site.token && !sync?.command && !error && <div className="mt-2 text-muted-foreground">Making your command…</div>}
      {sync?.status === "expired" && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground">That command expired after 10 minutes.</span>
          <Button size="sm" variant="outline" onClick={fresh} disabled={busy}>
            <RefreshCw /> New command
          </Button>
        </div>
      )}
      {error && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-destructive">{error}</span>
          <Button size="sm" variant="outline" onClick={fresh} disabled={busy}>
            Try again
          </Button>
        </div>
      )}
    </li>
  );
}

/**
 * the Add site box. He types a site (leboncoin.fr, leboncoin.*) and gets the one-line command to run on his Mac,
 * as before (his note 7 Dec: "This was supposed to be like a CLI thing that I run"). The command reads that
 * site's cookies from the browser this page is open in and sends them to the team; its row then shows in the list.
 */
export function AddSite({ sites }: { sites?: AuthSite[] }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState<PendingSite[]>(() => readPending());
  const [, setParams] = useSearchParams();

  const save = (next: PendingSite[]) => {
    setPending(next);
    writePending(next);
  };

  // a waiting site leaves once its row arrives in the list (synced after it was added)
  useEffect(() => {
    if (!sites) return;
    const left = pending.filter((p) => !sites.some((s) => s.pattern === p.pattern && s.syncedAt >= p.addedAt));
    if (left.length !== pending.length) save(left);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sites]);

  const add = (e: FormEvent) => {
    e.preventDefault();
    const r = patternFromInput(text);
    if ("error" in r) return setError(r.error);
    setError(undefined);
    save([{ pattern: r.pattern, addedAt: new Date().toISOString() }, ...pending.filter((p) => p.pattern !== r.pattern)]);
    setText("");
  };

  // the token goes into this page's address (pushed, so it lands in the browser's history): the Mac command finds
  // the browser profile this page is open in by it.
  const onToken = (pattern: string, token: string) => {
    save(readPending().map((p) => (p.pattern === pattern ? { ...p, token } : p)));
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set("sync", token);
        return next;
      },
      { replace: false },
    );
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
            <PendingRow
              key={p.pattern}
              site={p}
              onToken={(t) => onToken(p.pattern, t)}
              onDrop={() => save(pending.filter((x) => x.pattern !== p.pattern))}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
