import { useState } from "react";
import { api, type Milestone } from "@/api";
import type { CampaignOnboarding, OnboardingQuestion } from "@/api/campaign-types";
import { ErrorBox, Loading } from "@/components/common";
import { useChatAttach } from "@/components/ChatAttach";
import { WordsBox } from "@/components/WordsBox";
import { CardButton } from "@/components/ui/cardButton";
import { campaignVoiceBase, shortTo, useAnswerVoice } from "@/voice/AnswerVoice";
import { mutate, useQuery } from "@/lib/data";
import { worldId } from "@/lib/useSocial";

/**
 * (the owner: "he needs to call on like an OKR guy", "I want all the chapters in healthy state"): the Goal specialist's
 * onboarding on the campaign's first tab. Your first voice note became one objective with three key results; each chapter has one
 * question, answered from the note or asked now, one at a time, by voice or typed.
 */
const useOnboarding = (m: Milestone) => useQuery<CampaignOnboarding>(async () => api.getCampaignOnboarding(await worldId(), m.id), [m.id]);

const dayOf = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "");

function Steps({ o }: { o: CampaignOnboarding }) {
  const total = o.questions.length;
  return (
    <ol className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground" data-testid="onboarding-steps" aria-label="Onboarding steps">
      <li className="rounded-full border px-2 py-0.5 text-foreground">Your voice note</li>
      <li aria-hidden="true">→</li>
      <li className="rounded-full border px-2 py-0.5 text-foreground">Objective and 3 key results</li>
      <li aria-hidden="true">→</li>
      <li className={`rounded-full border px-2 py-0.5 ${o.answered === total ? "text-foreground" : "border-foreground font-medium text-foreground"}`}>
        {o.answered} of {total} chapters answered
      </li>
    </ol>
  );
}

function AnswerBox({ m, q, onSent }: { m: Milestone; q: OnboardingQuestion; onSent: () => void }) {
  const [words, setWords] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const files = useChatAttach({ enabled: false });
  const send = async (answer: string) => {
    const a = answer.trim();
    if (!a) return false;
    setBusy(true);
    setErr(undefined);
    try {
      await mutate(async () => api.answerCampaignOnboarding(await worldId(), m.id, { chapter: q.id, answer: a }));
      setWords("");
      onSent();
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const voice = useAnswerVoice({
    origin: `onboarding:${m.id}:${q.id}`,
    to: shortTo(q.ask),
    page: `onboarding of ${m.title}: ${q.label}: ${q.ask}`.slice(0, 200),
    typed: words,
    base: campaignVoiceBase(m.id),
    deliver: (reply) => send(reply).then((ok) => (ok ? undefined : Promise.reject(new Error("not saved")))),
    disabled: busy,
  });
  return (
    <section className="grid gap-2 rounded-xl border border-foreground/30 bg-card p-4" data-testid="onboarding-next" data-chapter={q.id}>
      <p className="text-xs uppercase tracking-wide text-muted-foreground">
        {q.answer ? "Answer again" : "Next question"} · {q.label}
      </p>
      <h3 className="text-lg font-semibold leading-snug">{q.ask}</h3>
      <WordsBox label={`Your answer for ${q.label}`} placeholder="Say it or type it" value={words} onChange={setWords} files={files} voice={voice} testid="onboarding-answer" />
      <div className="flex flex-wrap items-center gap-3">
        <CardButton disabled={busy || voice.busy || !words.trim()} onClick={() => void send(words)} data-testid="onboarding-send">
          {busy ? "Saving…" : "Send answer"}
        </CardButton>
        {err && <span className="text-sm text-red-700 dark:text-red-400">{err}</span>}
      </div>
    </section>
  );
}

function Question({ q, now, noteAt, onChange }: { q: OnboardingQuestion; now: boolean; noteAt: string | null; onChange: () => void }) {
  return (
    <li className="grid gap-0.5 px-3 py-2.5" data-testid="onboarding-question" data-chapter={q.id} data-answered={q.answer ? "yes" : "no"}>
      <div className="flex items-baseline gap-2">
        <span aria-hidden="true" className={q.answer ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground"}>
          {q.answer ? "✓" : now ? "→" : "○"}
        </span>
        <span className="text-sm font-medium">{q.label}</span>
        <span className="min-w-0 text-sm text-muted-foreground [overflow-wrap:anywhere]">{q.ask}</span>
      </div>
      {q.answer && (
        <p className="pl-5 text-sm [overflow-wrap:anywhere]">
          “{q.answer}”{" "}
          <span className="text-xs text-muted-foreground">
            {q.from === "voice note" ? "from your voice note" : "your answer"}
            {q.from === "voice note" ? (noteAt ? ` of ${dayOf(noteAt)}` : "") : q.at ? `, ${dayOf(q.at)}` : ""}
          </span>{" "}
          <button type="button" className="text-xs underline underline-offset-4 hover:text-foreground" onClick={onChange} data-testid="onboarding-change">
            Change
          </button>
        </p>
      )}
    </li>
  );
}

export function OnboardingPanel({ m }: { m: Milestone }) {
  const q = useOnboarding(m);
  // the question asked now: the first open one, or one he chose to answer again
  const [asked, setAsked] = useState<string>();
  if (q.error && !q.data) return <ErrorBox error={q.error} />;
  if (!q.data) return <Loading />;
  const o = q.data;
  if (!o.questions.length) return null;
  const r = o.record;
  return (
    <section id="onboarding" className="grid scroll-mt-4 gap-4" data-testid="campaign-onboarding">
      <div className="grid gap-1">
        <h2 className="text-base font-semibold">Onboarding by the Goal specialist</h2>
        <p className="text-sm text-muted-foreground">
          {r
            ? `Your first voice note became one objective with three key results. Each chapter has one question.`
            : "Leave the Goal specialist one voice note about what you want. It becomes one objective with three key results."}
        </p>
        <Steps o={o} />
      </div>
      {r && (
        <div className="grid gap-2 rounded-xl border bg-card p-4" data-testid="onboarding-objective">
          <p className="text-xs uppercase tracking-wide text-muted-foreground">
            Objective · from your voice note{r.voiceNote.at ? ` of ${dayOf(r.voiceNote.at)}` : ""}
          </p>
          <p className="text-lg font-semibold leading-snug" data-testid="onboarding-objective-name">
            {r.objective.name}
          </p>
          <ol className="divide-y rounded-lg border" data-testid="onboarding-krs">
            {r.keyResults.map((k, i) => (
              <li key={i} className="grid gap-0.5 px-3 py-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-4" data-testid="onboarding-kr">
                <div className="min-w-0">
                  <p className="text-sm font-medium [overflow-wrap:anywhere]">{k.label}</p>
                  {k.words && <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">You said: “{k.words}”</p>}
                </div>
                <p className="text-sm text-muted-foreground sm:text-right" data-testid="onboarding-kr-now">
                  Today <span className="tabular-nums text-foreground">{k.now}</span> · Target <span className="tabular-nums text-foreground">{k.target}</span>
                </p>
              </li>
            ))}
          </ol>
        </div>
      )}
      {r && (asked ? o.questions.find((x) => x.id === asked) : o.next) && (
        <AnswerBox key={asked ?? o.next!.id} m={m} q={(asked ? o.questions.find((x) => x.id === asked) : o.next)!} onSent={() => setAsked(undefined)} />
      )}
      {r && !o.next && !asked && (
        <p className="rounded-xl border px-4 py-3 text-sm" data-testid="onboarding-done">
          Every chapter has its answer.
        </p>
      )}
      <p className="text-xs text-muted-foreground" data-testid="onboarding-chapters-told">
        Every agent on this campaign is told these chapters when it starts, and reads your answers there.
      </p>
      <ul className="divide-y rounded-xl border bg-card" data-testid="onboarding-questions">
        {o.questions.map((x) => (
          <Question key={x.id} q={x} now={(asked ?? o.next?.id) === x.id} noteAt={r?.voiceNote.at ?? null} onChange={() => setAsked(x.id)} />
        ))}
      </ul>
      {r?.voiceNote.transcript && (
        <details className="rounded-xl border bg-card px-4 py-3" data-testid="onboarding-transcript">
          <summary className="cursor-pointer text-sm font-medium">Your whole voice note, kept</summary>
          <p className="mt-1 text-xs text-muted-foreground">{r.voiceNote.source}. The Goal specialist keeps every first note, to learn how customers think.</p>
          <p className="mt-2 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{r.voiceNote.transcript}</p>
        </details>
      )}
    </section>
  );
}
