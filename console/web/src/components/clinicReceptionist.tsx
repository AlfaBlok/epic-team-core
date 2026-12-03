import { useState } from "react";
import { apiCall } from "@/api/real";
import { useQuery } from "@/lib/data";
import { worldId } from "@/lib/useSocial";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * The owner's words, 2 Dec 2026 ("let's make this demo live in the customer environment to begin with"): an
 * EpicDesk Clinic workspace's receptionist, inside the workspace. The clinic file that names this workspace gives her name,
 * the call link and EpicDesk Clinic's own chapters (docs/totems/epic-desk-clinic.json): Inbox, Agent, Customers, Calls, Training.
 * The chapters are the clinic's one chapters page (clinicChapters.ts), read from the clinic records' server in Germany
 * through this workspace's own route (clinicWorkspace.ts), so the screen and the data stay one.
 */
export interface WorkspaceClinic {
  tenant: string;
  slug: string;
  clinic: string;
  city: string;
  receptionist: string;
  lang: string;
  madeUp: boolean;
  tabs: { id: string; label: string; holds?: string }[];
  callLink?: string;
  chapters: string;
  /** the training call's private link (objectives, how she introduces herself) */
  setupLink?: string;
  /** the clinic's Google calendars page */
  calendar?: string;
}

/** the workspace's clinic, or null when this workspace has none (every other workspace: nothing changes). */
export function useWorkspaceClinic(world?: string | false) {
  return useQuery<WorkspaceClinic | null>(async () => {
    // Home asks only in a customer's workspace (`world`); an objective's page asks in whichever workspace it is
    if (world === false) return null;
    const w = world || (await worldId());
    try {
      return await apiCall<WorkspaceClinic>("GET", `/tenants/${encodeURIComponent(w)}/clinic`);
    } catch {
      return null;
    }
  }, [world]);
}

export function ClinicReceptionistTab({ clinic }: { clinic: WorkspaceClinic }) {
  // the clinic's own inbox first (its follow-ups), then the chapters of its product file
  const chapters = [{ id: "inbox", label: "Inbox" }, ...clinic.tabs];
  const [at, setAt] = useState("inbox");
  const [n, setN] = useState(0);
  return (
    <section className="grid min-w-0 gap-4" data-testid="clinic-receptionist">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4">
        <div className="min-w-0">
          <p className="text-base font-semibold" data-testid="clinic-answer">
            {clinic.receptionist} answers {clinic.clinic}'s calls. Every call lands here.
          </p>
          <p className="text-sm text-muted-foreground">
            {clinic.city}
            {clinic.madeUp ? " · a demo clinic, its patients are made up" : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {clinic.callLink && (
            <Button asChild className="w-fit" data-testid="clinic-call">
              <a href={clinic.callLink} target="_blank" rel="noreferrer">
                Call {clinic.receptionist}
              </a>
            </Button>
          )}
          {clinic.setupLink && (
            <Button asChild variant="outline" className="w-fit" data-testid="clinic-training">
              <a href={clinic.setupLink} target="_blank" rel="noreferrer">
                Training call
              </a>
            </Button>
          )}
          {clinic.calendar && (
            <Button asChild variant="outline" className="w-fit" data-testid="clinic-calendar">
              <a href={clinic.calendar}>Calendars</a>
            </Button>
          )}
        </div>
      </div>
      <nav className="flex min-w-0 flex-wrap gap-1.5" aria-label="Chapters" data-testid="clinic-chapters">
        {chapters.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => {
              setAt(t.id);
              setN((x) => x + 1);
            }}
            className={cn("rounded-full border px-3 py-1 text-sm", at === t.id ? "border-foreground bg-foreground text-background" : "bg-background text-foreground")}
            data-testid={`clinic-chapter-${t.id}`}
          >
            {t.label}
          </button>
        ))}
        <button type="button" onClick={() => setN((x) => x + 1)} className="ml-auto text-sm text-muted-foreground underline underline-offset-4" data-testid="clinic-refresh">
          Refresh
        </button>
      </nav>
      <iframe
        key={`${at}-${n}`}
        title={`${clinic.clinic}: ${chapters.find((t) => t.id === at)?.label ?? "Inbox"}`}
        src={clinic.chapters}
        // the chapter is scrolled to inside the frame only: an #anchor would scroll this page too, past the answer
        onLoad={(e) => {
          try {
            const win = e.currentTarget.contentWindow;
            const el = win?.document.getElementById(at);
            if (win && el) win.scrollTo(0, el.getBoundingClientRect().top + win.scrollY - 8);
          } catch {
            /* not readable: the frame stays at its top */
          }
        }}
        className="h-[75vh] w-full min-w-0 rounded-xl border bg-background"
        data-testid="clinic-frame"
      />
    </section>
  );
}
