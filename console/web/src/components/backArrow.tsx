import { useLocation, useNavigate } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** The installed app (home-screen PWA, iOS or desktop) has no browser back button of its own. */
export const installedApp = () =>
  typeof window !== "undefined" &&
  (window.matchMedia?.("(display-mode: standalone)").matches ||
    window.matchMedia?.("(display-mode: window-controls-overlay)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true);

/** How many steps into the app's own history this screen is (react-router keeps it as `idx`; 0 = the first screen). */
export const historyStep = () => {
  const idx = (window.history.state as { idx?: unknown } | null)?.idx;
  return typeof idx === "number" ? idx : 0;
};

/** One level up from a screen: its last path part dropped (/sets/team-goal -> /sets, /inbox -> /), Home at the top. */
export const parentPath = (pathname: string) => {
  const parts = pathname.split("/").filter(Boolean);
  parts.pop();
  return parts.length ? `/${parts.join("/")}` : "/";
};

/**
 * The owner (18 Nov): the installed app hides the browser's back button, so the top bar
 * carries a back arrow, left of the bar on the desktop and the phone. In a browser tab it never shows: the
 * browser's own back is already there.
 * The owner (15 Dec, vn_350b3c30): "The back button disappeared from the UX. I need it back." It hid itself whenever
 * the app's own history step read 0: a screen opened fresh (a world switch, a reload, a link from outside the app) or
 * a link tapped during a voice note or call (voice/linkGuard pushed a step without the router's count). So now it shows
 * on every screen but Home: with a step to go back to it goes back one step, else it goes one level up (replacing the
 * screen, so up and back never loop) until Home.
 * On a phone it keeps its 40 px tap area (polish.css) but sits closer to the edge and the menu (vn_62a29765).
 */
export function BackArrow({ className, installed = installedApp }: { className?: string; installed?: () => boolean }) {
  const { pathname } = useLocation(); // read again on every move, so the arrow comes and goes with the screen
  const navigate = useNavigate();
  const step = historyStep();
  if (!installed() || (step < 1 && pathname === "/")) return null;
  const back = () => (historyStep() >= 1 ? navigate(-1) : navigate(parentPath(pathname), { replace: true }));
  return (
    <Button variant="ghost" size="icon" className={cn("shrink-0 max-md:-ml-1.5 max-md:-mr-1 max-[379px]:mx-0 max-[379px]:h-9 max-[379px]:w-8 md:h-8 md:w-8", className)} aria-label="Back" title="Back" onClick={back} data-testid="topbar-back">
      <ArrowLeft className="h-5 w-5 md:h-4 md:w-4" />
    </Button>
  );
}
