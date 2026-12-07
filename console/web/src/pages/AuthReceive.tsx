import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "@/api";
import { PageHeader } from "@/components/common";
import { parseCookieString, parseReceiveHash, patternForHost, readPending } from "@/lib/sendToTeam";

type State =
  | { step: "sending"; host: string }
  | { step: "done"; host: string; pattern: string; count: number; warning?: string }
  | { step: "error"; message: string };

/**
 * where the "Send to team" bookmark lands. The fragment (host and that page's cookies) is read once and wiped
 * from the address bar, then a fresh one-time sync for the site is started as him and the cookies go up with it.
 * Nothing is shown of the values.
 */
export function AuthReceivePage() {
  const [state, setState] = useState<State>();
  const ran = useRef(false);
  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    const got = parseReceiveHash(window.location.hash);
    // wipe the cookies from the address bar and history at once
    window.history.replaceState(null, "", window.location.pathname);
    if (!got) return setState({ step: "error", message: "Nothing came with this page. Open the site and tap Send to team there." });
    const cookies = parseCookieString(got.cookies, got.host);
    if (cookies.length === 0) return setState({ step: "error", message: `${got.host} gave no cookies this page can read. Load the site fully, then tap Send to team again.` });
    setState({ step: "sending", host: got.host });
    (async () => {
      const listed = await api.listAuthSites().then((s) => s.map((x) => x.pattern)).catch(() => [] as string[]);
      const pattern = patternForHost(got.host, [...readPending().map((p) => p.pattern), ...listed]);
      const sync = await api.startAuthSync({ patterns: [pattern], browser: "Chrome" });
      const res = await api.uploadAuthSync(sync.token, { browser: "Chrome", profile: "Send to team", profileName: "your browser", cookies });
      const site = res.result?.sites.find((s) => s.pattern === pattern);
      setState({ step: "done", host: got.host, pattern, count: site?.cookieCount ?? cookies.length, warning: site?.warning });
    })().catch((e: Error) => setState({ step: "error", message: e.message }));
  }, []);

  return (
    <>
      <PageHeader title="Send to team" />
      <p
        className="mb-4 rounded-md border border-foreground/70 border-l-[6px] border-l-emerald-800 bg-card px-4 py-3 text-base font-medium leading-snug text-foreground sm:text-lg dark:border-l-emerald-500"
        data-testid="receive-punchline"
      >
        {!state || state.step === "sending"
          ? `Sending ${state?.host ?? "the site"} to the team…`
          : state.step === "done"
            ? `${state.host} is with the team: ${state.count} cookies saved for ${state.pattern}.`
            : state.message}
      </p>
      {state?.step === "done" && state.warning && <p className="mb-4 text-sm text-destructive">{state.warning}</p>}
      <p className="text-sm">
        <Link to={`/auth?focus=${encodeURIComponent(state?.step === "done" ? state.pattern : "add-site")}`} className="underline">
          Back to Browser auth
        </Link>
      </p>
      <p className="mt-4 text-xs text-muted-foreground">
        Values are stored encrypted and never shown.
      </p>
    </>
  );
}
