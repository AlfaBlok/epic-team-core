import { useEffect, useState } from "react";
import { ArrowDown, ArrowRight, Phone } from "lucide-react";
import { apiCall } from "@/api/real";
import { useQuery } from "@/lib/data";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { WorkspaceClinic } from "@/components/clinicReceptionist";
import { useCallDock } from "@/voice/CallPanel";
import { whoAnswers } from "@/voice/whoAnswers";

/**
 * EpicDesk's own screen (the owner's voice notes of 4 Dec 2026, 11:02 to 11:09Z): "the minimal required version of ...
 * Epic Team"; "one objective could be ... man the WhatsApp and the telephone"; "the key results are things like number of
 * calls missed ... target is zero"; "a chapter which is voice agents ... the manager and the receptionist ... choose the
 * voice ... faster, slower ... the learnings are totally visible ... they can edit the learnings"; "minimum amount of
 * chapters possible"; "the inbox needs to be very clear, and then there needs to be phone icons everywhere".
 *
 *   the business (a wheel) ─▶ its objective, its key results
 *                          └▶ chapters: Inbox · Voice agents · Customers · Calls
 *
 * One read, GET /api/tenants/<ws>/desk (server clinicDesk.ts); Inbox, Customers and Calls are the clinic's own chapters page.
 */

type Light = "green" | "amber" | "red" | "none";
interface DeskKeyResult {
  id: string;
  name: string;
  target: string;
  current: string | null;
  light: Light;
  note?: string;
}
interface DeskAgent {
  id: string;
  role: string;
  name: string;
  does: string;
  timeline: { at: string | null; what: string }[];
  tools: { name: string; ok: boolean | null }[];
  testedAt?: string;
  voice?: { id: string | null; speed: number | null };
  learnings?: { text: string; at: string; from: string }[];
}
interface DeskWheel {
  slug: string;
  name: string;
  receptionist: string;
  objective: { id: string; name: string };
  keyResults: DeskKeyResult[];
  agents: DeskAgent[];
}
export interface DeskView {
  tenant: string;
  business: string;
  wheels: DeskWheel[];
  recording: { version: string; review: string; rules: { id: string; rule: string; state: "on" | "todo" }[] };
}

/** the same lists the server checks a pick against (clinicDesk.ts DESK_VOICES, DESK_SPEEDS). */
const VOICES = [
  { id: "Xb7hH8MSUJpSbSDYk0k2", name: "Alice", sounds: "Clear and warm, British" },
  { id: "EXAVITQu4vr4xnSDxMaL", name: "Sarah", sounds: "Soft and calm" },
  { id: "FGY2WhTYpPnrIDTdsKH5", name: "Laura", sounds: "Bright and quick" },
  { id: "XrExE9yKIg1WjnnlVkGX", name: "Matilda", sounds: "Friendly and even" },
  { id: "JBFqnCBsd6RMkjVDRZzb", name: "George", sounds: "Low and steady, British" },
  { id: "onwK4e9ZLuTAKqWW03F9", name: "Daniel", sounds: "Calm and formal" },
];
const SPEEDS = [
  { speed: 0.9, name: "Slower" },
  { speed: 1, name: "Normal" },
  { speed: 1.1, name: "Faster" },
];

/** her tools in the practice's words. */
const TOOL_WORDS: Record<string, string> = {
  free_slots: "Find free times",
  book_appointment: "Book",
  move_appointment: "Move a booking",
  send_invite: "Send the invite",
  find_customer: "Recall a caller",
  file_ticket: "Pass a task to you",
  propose_learning: "Propose a learning",
  book_follow_up: "Book a call back",
  qualify_lead: "Note a new client",
  transfer_to_agent: "Hand over the call",
  note_for_team: "Leave you a note",
  end_call: "End the call",
};
const toolWords = (n: string) => TOOL_WORDS[n] ?? n.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const when = (iso: string | null) => {
  if (!iso) return "Each call";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${iso.length > 10 ? `, ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}` : ""}`;
};

const CHAPTERS = [
  { id: "inbox", label: "Inbox" },
  { id: "voice", label: "Voice agents" },
  { id: "customers", label: "Customers" },
  { id: "calls", label: "Calls" },
] as const;
type ChapterId = (typeof CHAPTERS)[number]["id"];

export function useDesk(world: string | undefined, again = 0) {
  return useQuery<DeskView | null>(async () => {
    if (!world) return null;
    try {
      return await apiCall<DeskView>("GET", `/tenants/${encodeURIComponent(world)}/desk`);
    } catch {
      return null;
    }
  }, [world, again]);
}

const DOT: Record<Light, string> = { green: "bg-emerald-600", amber: "bg-amber-500", red: "bg-red-600", none: "bg-muted-foreground/30" };

export function DeskHome({ clinic, world }: { clinic: WorkspaceClinic; world: string }) {
  const [again, setAgain] = useState(0);
  const desk = useDesk(world, again);
  const [wheelAt, setWheelAt] = useState(0);
  // a link may open a chapter: cloud.epicdesk.app/#voice (or ?focus=voice) lands on Voice agents
  const [at, setAt] = useState<ChapterId>(() => {
    const want = typeof location === "undefined" ? "" : (location.hash.slice(1) || new URLSearchParams(location.search).get("focus") || "").toLowerCase();
    return (CHAPTERS.find((c) => c.id === want)?.id ?? "inbox") as ChapterId;
  });
  const v = desk.data;
  const wheel = v?.wheels[Math.min(wheelAt, (v?.wheels.length ?? 1) - 1)];
  // each wheel (business) opens its own clinic view: its call link, its receptionist, its chapters page
  const slug = wheel?.slug ?? clinic.slug;
  const other = useQuery<WorkspaceClinic | null>(async () => {
    if (slug === clinic.slug) return null;
    try {
      return await apiCall<WorkspaceClinic>("GET", `/tenants/${encodeURIComponent(world)}/clinic?wheel=${encodeURIComponent(slug)}`);
    } catch {
      return null;
    }
  }, [slug, world, clinic.slug]);
  const shown = slug === clinic.slug ? clinic : (other.data ?? undefined);
  const missed = wheel?.keyResults.find((k) => k.id === "missed-calls");
  const answer =
    missed?.current == null
      ? `${wheel?.receptionist ?? clinic.receptionist} answers ${wheel?.name ?? clinic.clinic}'s phone. Every call lands in your inbox.`
      : missed.current === "0"
        ? `${wheel?.receptionist ?? clinic.receptionist} answers ${wheel?.name ?? clinic.clinic}'s phone. No missed calls this week.`
        : `${wheel?.receptionist ?? clinic.receptionist} missed ${missed.current} call${missed.current === "1" ? "" : "s"} this week.`;
  return (
    <div className="grid min-w-0 max-w-4xl gap-10 pb-16 sm:gap-12" data-testid="desk-home">
      {v && v.wheels.length > 1 && (
        <nav className="-mb-4 flex min-w-0 gap-1 overflow-x-auto sm:-mb-6" aria-label="Your businesses" data-testid="desk-wheels">
          {v.wheels.map((w, i) => (
            <button
              key={w.slug}
              type="button"
              onClick={() => setWheelAt(i)}
              aria-pressed={i === wheelAt}
              data-testid={`desk-wheel-${w.slug}`}
              className={cn("shrink-0 rounded-md px-3 py-1.5 text-sm", i === wheelAt ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground")}
            >
              {w.name}
            </button>
          ))}
        </nav>
      )}

      <header className="grid min-w-0 gap-5">
        <div className="grid min-w-0 gap-2">
          <h1 className="text-2xl font-semibold tracking-tight [overflow-wrap:anywhere] sm:text-3xl" data-testid="desk-business">
            {wheel?.name ?? clinic.clinic}
          </h1>
          <p className="max-w-2xl text-base text-muted-foreground" data-testid="desk-answer">
            {answer}
          </p>
        </div>
        {shown?.callLink && (
          <div>
            <Button asChild size="lg" className="h-12 gap-2 px-5 text-base phone:w-full" data-testid="desk-call">
              <a href={shown.callLink} target="_blank" rel="noreferrer">
                <Phone className="h-4 w-4" aria-hidden />
                Call {shown.receptionist}
              </a>
            </Button>
          </div>
        )}
      </header>

      {wheel && <KeyResults wheel={wheel} />}

      <section className="grid min-w-0 gap-6" aria-label="Chapters">
        <nav className="flex min-w-0 gap-6 overflow-x-auto border-b" aria-label="Chapters" data-testid="desk-chapters">
          {CHAPTERS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setAt(t.id)}
              className={cn("-mb-px shrink-0 border-b-2 pb-3 text-[15px]", at === t.id ? "border-foreground font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}
              data-testid={`desk-chapter-${t.id}`}
              aria-current={at === t.id ? "page" : undefined}
            >
              {t.label}
            </button>
          ))}
        </nav>
        {at === "voice" ? (
          wheel && v ? <VoiceAgents wheel={wheel} recording={v.recording} callLink={shown?.callLink} tenant={world} onSaved={() => setAgain((x) => x + 1)} /> : <p className="text-sm text-muted-foreground">Loading…</p>
        ) : shown ? (
          <ChapterFrame key={shown.slug} clinic={shown} at={at} />
        ) : (
          <p className="text-sm text-muted-foreground">Opening…</p>
        )}
      </section>
    </div>
  );
}

function KeyResults({ wheel }: { wheel: DeskWheel }) {
  return (
    <section className="grid min-w-0 gap-4" aria-label={`${wheel.objective.name}: its key results`} data-testid="desk-objective">
      <h2 className="text-lg font-semibold tracking-tight">{wheel.objective.name}</h2>
      <ul className="grid min-w-0 gap-px overflow-hidden rounded-lg bg-border sm:grid-cols-2" data-testid="desk-key-results">
        {wheel.keyResults.map((k) => (
          <li key={k.id} className="grid min-w-0 content-start gap-2 bg-background p-5" data-testid={`desk-kr-${k.id}`}>
            <div className="flex min-w-0 items-center gap-2">
              <span className={cn("h-2 w-2 shrink-0 rounded-full", DOT[k.light])} aria-hidden />
              <span className="min-w-0 text-sm text-muted-foreground">{k.name}</span>
            </div>
            <div className="flex min-w-0 items-baseline gap-3">
              <span className="text-4xl font-semibold tabular-nums tracking-tight">{k.current ?? "–"}</span>
              <span className="text-sm text-muted-foreground">target {k.target}</span>
            </div>
            {k.note && <p className="text-sm text-muted-foreground">{k.note}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}

function ChapterFrame({ clinic, at }: { clinic: WorkspaceClinic; at: ChapterId }) {
  const [n, setN] = useState(0);
  useEffect(() => setN((x) => x + 1), [at]);
  return (
    <iframe
      key={`${at}-${n}`}
      title={`${clinic.clinic}: ${CHAPTERS.find((t) => t.id === at)?.label ?? "Inbox"}`}
      src={clinic.chapters}
      // the clinic's chapters page shows only this chapter here: its own head, hero and tabs are EpicDesk's screen already
      onLoad={(e) => {
        const frame = e.currentTarget;
        try {
          const doc = frame.contentDocument;
          if (!doc) return;
          const st = doc.createElement("style");
          st.textContent = `body>*:not(main){display:none!important}main>*:not(#${at}){display:none!important}main{padding:0!important;margin:0!important;max-width:none!important}body{background:transparent!important}#${at}>h2:first-child{display:none}`;
          doc.head.appendChild(st);
          const fit = () => (frame.style.height = `${Math.max(320, doc.documentElement.scrollHeight)}px`);
          fit();
          new ResizeObserver(fit).observe(doc.body);
        } catch {
          /* not readable: the frame shows the whole page */
        }
      }}
      className="h-[75vh] w-full min-w-0 bg-background"
      data-testid="desk-frame"
    />
  );
}

/** who does what, drawn: callers reach the front desk, everything lands in your inbox, you talk to the desk manager. */
function DeskDiagram({ receptionist }: { receptionist: string }) {
  const Box = ({ title, line, strong }: { title: string; line: string; strong?: boolean }) => (
    <div className={cn("grid min-w-0 gap-0.5 rounded-lg p-3", strong ? "bg-foreground text-background" : "bg-muted")}>
      <span className="text-sm font-semibold">{title}</span>
      <span className={cn("text-xs", strong ? "text-background/75" : "text-muted-foreground")}>{line}</span>
    </div>
  );
  const Arrow = () => (
    <>
      <ArrowRight className="hidden h-4 w-4 shrink-0 self-center text-muted-foreground sm:block" aria-hidden />
      <ArrowDown className="h-4 w-4 justify-self-center text-muted-foreground sm:hidden" aria-hidden />
    </>
  );
  return (
    <figure className="grid min-w-0 gap-3" data-testid="desk-diagram" aria-label="How your desk works">
      <div className="grid min-w-0 gap-2 sm:grid-cols-[1fr_auto_1fr_auto_1fr_auto_1fr] sm:items-stretch">
        <Box title="Callers" line="Phone, WhatsApp, web" />
        <Arrow />
        <Box title={`${receptionist}, front desk`} line="Answers, books, reminds" strong />
        <Arrow />
        <Box title="Your inbox" line="Every call, one card" />
        <Arrow />
        <Box title="You and the desk manager" line="You talk, it changes her" />
      </div>
      <figcaption className="text-sm text-muted-foreground">The learner reads every call and puts what she should learn in your inbox. Nothing reaches her without your yes.</figcaption>
    </figure>
  );
}

function VoiceAgents({ wheel, recording, callLink, tenant, onSaved }: { wheel: DeskWheel; recording: DeskView["recording"]; callLink?: string; tenant: string; onSaved: () => void }) {
  return (
    <div className="grid min-w-0 gap-10" data-testid="desk-voice-agents">
      <DeskDiagram receptionist={wheel.receptionist} />
      {wheel.agents
        .filter((a) => a.role === "Front desk" || a.role === "Desk manager")
        .map((a) => (
          <AgentPanel key={a.id} a={a} wheel={wheel} callLink={a.role === "Front desk" ? callLink : undefined} tenant={tenant} onSaved={onSaved} />
        ))}
      <section className="grid min-w-0 gap-3" data-testid="desk-recording" aria-label="What we record">
        <h3 className="text-base font-semibold">What we record</h3>
        <p className="text-sm text-muted-foreground">
          Rules {recording.version}. {recording.review}
        </p>
        <ul className="grid min-w-0 gap-2">
          {recording.rules.map((r) => (
            <li key={r.id} className="flex min-w-0 gap-3 text-[15px]">
              <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", r.state === "on" ? "bg-emerald-600" : "bg-muted-foreground/30")} aria-hidden />
              <span className="min-w-0">
                {r.rule}
                {r.state === "todo" && <span className="text-muted-foreground"> Not built yet.</span>}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function ManagerCall() {
  const who = whoAnswers.teamDesk();
  const call = useCallDock({ base: who.base, callee: who.callee, name: who.name, label: `Call ${who.name}`, where: who.name, wide: true, hideUnavailable: true, noLang: true, hint: "Everything about your desk, in English or Spanish." });
  if (!call.button && !call.onCall) return null;
  return (
    <div className="grid min-w-0 gap-2" data-testid="desk-manager-call">
      {!call.onCall && call.button}
      {call.onCall && call.bar}
      {call.onCall && call.live && <ol className="grid gap-2">{call.live}</ol>}
    </div>
  );
}

function AgentPanel({ a, wheel, callLink, tenant, onSaved }: { a: DeskAgent; wheel: DeskWheel; callLink?: string; tenant: string; onSaved: () => void }) {
  const front = a.role === "Front desk";
  const passed = a.tools.filter((t) => t.ok).length;
  return (
    <section className="grid min-w-0 gap-6 rounded-xl bg-muted/50 p-5 sm:p-6" data-testid={`desk-agent-${front ? "front" : "manager"}`} aria-label={`${a.role}: ${front ? wheel.receptionist : a.name}`}>
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-4">
        <div className="grid min-w-0 gap-1">
          <h3 className="text-lg font-semibold">
            {front ? `${a.role}: ${wheel.receptionist}` : a.role}
          </h3>
          <p className="max-w-xl text-[15px] text-muted-foreground">{a.does}</p>
        </div>
        {front && callLink ? (
          <Button asChild variant="outline" className="gap-2" data-testid="desk-front-call">
            <a href={callLink} target="_blank" rel="noreferrer">
              <Phone className="h-4 w-4" aria-hidden />
              Call {wheel.receptionist}
            </a>
          </Button>
        ) : !front ? (
          <ManagerCall />
        ) : null}
      </div>

      {front && a.voice && <VoicePick slug={wheel.slug} tenant={tenant} voice={a.voice} onSaved={onSaved} />}

      <div className="grid min-w-0 gap-6 lg:grid-cols-2">
        <div className="grid min-w-0 content-start gap-3">
          <h4 className="text-sm font-semibold">What {front ? "she" : "it"} knows, and when</h4>
          <ol className="grid min-w-0 gap-3 border-l pl-4" data-testid="desk-timeline">
            {a.timeline.map((t, i) => (
              <li key={i} className="relative grid min-w-0 gap-0.5">
                <span className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full bg-foreground" aria-hidden />
                <span className="text-xs tabular-nums text-muted-foreground">{when(t.at)}</span>
                <span className="text-[15px]">{t.what}</span>
              </li>
            ))}
          </ol>
        </div>
        <div className="grid min-w-0 content-start gap-3">
          <h4 className="text-sm font-semibold">
            {front ? "Her" : "Its"} tools{a.tools.length ? `: ${passed} of ${a.tools.length} working` : ""}
          </h4>
          {a.tools.length && !front ? (
            <p className="text-[15px]" data-testid="desk-tools">
              {passed === a.tools.length ? "Every tool passed its last test." : `${a.tools.length - passed} failed the last test.`}
            </p>
          ) : a.tools.length ? (
            <ul className="flex min-w-0 flex-wrap gap-2" data-testid="desk-tools">
              {a.tools.map((t) => (
                <li key={t.name} className="flex items-center gap-2 rounded-md bg-background px-2.5 py-1.5 text-sm" title={t.ok ? "Passed the last test" : "Failed the last test"}>
                  <span className={cn("h-2 w-2 rounded-full", t.ok ? "bg-emerald-600" : t.ok === false ? "bg-red-600" : "bg-muted-foreground/30")} aria-hidden />
                  {toolWords(t.name)}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">Not tested yet.</p>
          )}
          {a.testedAt && <p className="text-xs text-muted-foreground">Each tool really called in a test call, {when(a.testedAt)}.</p>}
        </div>
      </div>

      {front && a.learnings && <Learnings slug={wheel.slug} tenant={tenant} name={wheel.receptionist} lines={a.learnings} onSaved={onSaved} />}
    </section>
  );
}

function VoicePick({ slug, tenant, voice, onSaved }: { slug: string; tenant: string; voice: NonNullable<DeskAgent["voice"]>; onSaved: () => void }) {
  const [id, setId] = useState(voice.id);
  const [speed, setSpeed] = useState(voice.speed ?? 1);
  const [state, setState] = useState<"" | "saving" | "saved" | "failed">("");
  const save = async (b: { voiceId?: string; speed?: number }) => {
    setState("saving");
    try {
      await apiCall("POST", `/tenants/${encodeURIComponent(tenant)}/desk/${encodeURIComponent(slug)}/voice`, b);
      setState("saved");
      onSaved();
    } catch {
      setState("failed");
    }
  };
  return (
    <div className="grid min-w-0 gap-4" data-testid="desk-voice-pick">
      <div className="grid min-w-0 gap-2">
        <h4 className="text-sm font-semibold">Her voice</h4>
        <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Her voice">
          {VOICES.map((x) => (
            <button
              key={x.id}
              type="button"
              role="radio"
              aria-checked={id === x.id}
              onClick={() => {
                setId(x.id);
                void save({ voiceId: x.id });
              }}
              className={cn("grid min-w-0 gap-0.5 rounded-lg px-3 py-2.5 text-left", id === x.id ? "bg-foreground text-background" : "bg-background hover:bg-background/70")}
            >
              <span className="text-sm font-medium">{x.name}</span>
              <span className={cn("truncate text-xs", id === x.id ? "text-background/75" : "text-muted-foreground")}>{x.sounds}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <h4 className="text-sm font-semibold">Her pace</h4>
        <div className="flex gap-1 rounded-lg bg-background p-1" role="radiogroup" aria-label="Her pace">
          {SPEEDS.map((x) => (
            <button
              key={x.speed}
              type="button"
              role="radio"
              aria-checked={speed === x.speed}
              onClick={() => {
                setSpeed(x.speed);
                void save({ speed: x.speed });
              }}
              className={cn("rounded-md px-3 py-1.5 text-sm", speed === x.speed ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground")}
            >
              {x.name}
            </button>
          ))}
        </div>
        <span className="text-xs text-muted-foreground" aria-live="polite" data-testid="desk-voice-state">
          {state === "saving" ? "Saving…" : state === "saved" ? "Saved. Her next call uses it." : state === "failed" ? "It did not save. Try again." : ""}
        </span>
      </div>
    </div>
  );
}

function Learnings({ slug, tenant, name, lines, onSaved }: { slug: string; tenant: string; name: string; lines: { text: string; at: string; from: string }[]; onSaved: () => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string[]>(lines.map((l) => l.text));
  const [state, setState] = useState<"" | "saving" | "failed">("");
  useEffect(() => setDraft(lines.map((l) => l.text)), [lines]);
  const save = async () => {
    setState("saving");
    try {
      await apiCall("PUT", `/tenants/${encodeURIComponent(tenant)}/desk/${encodeURIComponent(slug)}/learnings`, { lines: draft.filter((x) => x.trim()) });
      setState("");
      setEditing(false);
      onSaved();
    } catch {
      setState("failed");
    }
  };
  return (
    <div className="grid min-w-0 gap-3" data-testid="desk-learnings">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-semibold">
          What {name} has learned: {lines.length} line{lines.length === 1 ? "" : "s"}
        </h4>
        {!editing && (
          <Button size="sm" variant="ghost" onClick={() => setEditing(true)} data-testid="desk-learnings-edit">
            Edit
          </Button>
        )}
      </div>
      {!editing ? (
        lines.length ? (
          <ol className="grid min-w-0 gap-2">
            {lines.map((l, i) => (
              <li key={i} className="grid min-w-0 gap-0.5 rounded-md bg-background px-3 py-2">
                <span className="text-[15px]">{l.text}</span>
                <span className="text-xs text-muted-foreground">
                  {when(l.at)}
                  {l.from ? `, from ${l.from}` : ""}
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-sm text-muted-foreground">Nothing yet. What you approve in your inbox, or add here, becomes one line she reads before every call.</p>
        )
      ) : (
        <div className="grid min-w-0 gap-2">
          {draft.map((t, i) => (
            <div key={i} className="flex min-w-0 items-start gap-2">
              <textarea
                value={t}
                rows={2}
                onChange={(e) => setDraft(draft.map((x, j) => (j === i ? e.target.value : x)))}
                className="min-w-0 flex-1 resize-y rounded-md border bg-background px-3 py-2 text-[15px]"
                aria-label={`Learning ${i + 1}`}
              />
              <Button size="sm" variant="ghost" onClick={() => setDraft(draft.filter((_, j) => j !== i))} aria-label={`Remove learning ${i + 1}`}>
                Remove
              </Button>
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => setDraft([...draft, ""])} data-testid="desk-learnings-add">
              Add a line
            </Button>
            <Button size="sm" onClick={() => void save()} disabled={state === "saving"} data-testid="desk-learnings-save">
              {state === "saving" ? "Saving…" : "Save"}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setDraft(lines.map((l) => l.text));
                setEditing(false);
              }}
            >
              Cancel
            </Button>
            {state === "failed" && <span className="self-center text-xs text-red-600">It did not save. Try again.</span>}
          </div>
        </div>
      )}
    </div>
  );
}
