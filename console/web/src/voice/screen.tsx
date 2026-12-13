import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { INBOX_PATH } from "@/components/inboxLine";
import { scorecardHref } from "@/lib/scorecards";

/**
 * (his call call_1a3080f1, 13 Dec: "as I'm talking to the team desk ... it could actually show up, show me like
 * the items on the inbox, and I can kind of voice control it fully"): the desk call moves his own screen. Calls are the
 * tab's, above the router (App.tsx), so the router's navigate is handed up here by <ScreenDriver/>, which sits inside it.
 */
let go: ((to: string) => void) | undefined;

/** the pages the voice may open for him; an objective by its id, a card on the inbox. */
export type ScreenPage = "inbox" | "objectives" | "home" | "chat" | "objective";
export const SCREEN_PAGES: readonly ScreenPage[] = ["inbox", "objectives", "home", "chat", "objective"];

export function screenPath(page: ScreenPage, id?: string): string | undefined {
  if (page === "inbox") return `/${INBOX_PATH}`;
  // Home is his objectives view (App.tsx: "Home is the goals view")
  if (page === "objectives" || page === "home") return "/";
  if (page === "chat") return "/chat";
  if (page === "objective") return id ? scorecardHref(id) : undefined;
  return undefined;
}

const here = (win: Window) => `${win.location.pathname}${win.location.search}`;

/** open `path` on his screen (nothing when he is already there); false when no page can move (no router yet). */
export function goOnScreen(path: string, win: Window | undefined = typeof window === "undefined" ? undefined : window): boolean {
  if (!go) return false;
  if (win && (here(win) === path || win.location.pathname === path)) return true;
  go(path);
  return true;
}

/** the voice's show_on_screen: a page by name; the answer is what the voice tells him. */
export function openOnScreen(p: { page: string; id?: string; name?: string }): string {
  const page = (SCREEN_PAGES as readonly string[]).includes(p.page) ? (p.page as ScreenPage) : undefined;
  if (!page) return `not shown: no page called ${p.page} (only ${SCREEN_PAGES.join(", ")})`;
  const path = screenPath(page, p.id);
  if (!path) return "not shown: say which objective";
  if (!goOnScreen(path)) return "not shown: this screen cannot move";
  return `shown: ${page === "objective" ? (p.name ?? "the objective") : page === "home" || page === "objectives" ? "his objectives on Home" : `his ${page}`} is on his screen now`;
}

/** wait until `show()` finds its element (a page just opened draws its cards a moment later), up to `ms`. */
export function showWhenDrawn(show: () => boolean, ms = 6_000, every = 250): Promise<boolean> {
  if (show()) return Promise.resolve(true);
  return new Promise((done) => {
    const t0 = Date.now();
    const tick = setInterval(() => {
      if (show()) {
        clearInterval(tick);
        done(true);
      } else if (Date.now() - t0 > ms) {
        clearInterval(tick);
        done(false);
      }
    }, every);
  });
}

/** inside the router: hands its navigate to the call (one per app; the last mounted wins, unmount takes it back). */
export function ScreenDriver() {
  const navigate = useNavigate();
  useEffect(() => {
    const mine = (to: string) => navigate(to);
    go = mine;
    return () => {
      if (go === mine) go = undefined;
    };
  }, [navigate]);
  return null;
}

/** tests only */
export function setScreenGo(f: ((to: string) => void) | undefined) {
  go = f;
}
