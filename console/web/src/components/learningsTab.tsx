import { api } from "@/api";
import { ErrorBox, Loading } from "@/components/common";
import { useQuery } from "@/lib/data";
import { useState } from "react";
import type { AgentLearning } from "@/api/totem-types";

const KIND: Record<string, string> = { test: "Test", number: "Measured number", rule: "Rule a gate enforces", bad: "Check" };

/** the proof under one learning: its check and its state, then before and after side by side. */
function Proof({ l }: { l: AgentLearning }) {
  const c = l.check;
  const tone = c?.state === "passing" ? "text-green-700 dark:text-green-400" : c?.state === "failing" ? "text-red-700 dark:text-red-400" : "text-muted-foreground";
  const seen = (label: string, x?: AgentLearning["before"]) => (
    <div className="grid min-w-0 gap-0.5 rounded-lg border p-2" data-testid={`learning-${label.toLowerCase()}`}>
      <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</span>
      {x ? (
        <span className="text-sm">
          {x.what}{" "}
          <span className="text-xs text-muted-foreground">
            {x.at}
            {x.link ? (
              <>
                {" · "}
                <a className="text-primary underline-offset-2 hover:underline" href={x.link} target="_blank" rel="noreferrer">
                  evidence
                </a>
              </>
            ) : null}
          </span>
        </span>
      ) : (
        <span className="text-sm text-muted-foreground">Not written yet.</span>
      )}
    </div>
  );
  return (
    <div className="grid gap-1.5" data-testid="learning-proof" data-state={c?.state ?? "no check"}>
      <p className={`text-xs ${tone}`} title={c?.cmd}>
        {c ? `${KIND[c.kind]}: ${c.state === "not run" ? "not run yet" : `${c.state}${c.since ? ` since ${c.since.slice(0, 10)}` : ""}`}${c.expect ? ` (expect ${c.expect})` : ""}` : "No check yet"}
      </p>
      {(l.before || l.after || c) && (
        <div className="grid gap-1.5 sm:grid-cols-2">
          {seen("Before", l.before)}
          {seen("After", l.after)}
        </div>
      )}
    </div>
  );
}

/**
 * A wheel's Learnings tab. The owner, voice note
 * e-25438b (3 Dec): "When we say that something can learn, it's like, look, we have this evidence ... Before and after,
 * and then the thing has learned." Every agent, a persona or a voice agent, is born with one Learnings file; its every
 * wake or call build reads its newest lines. Answer first (how many agents, how many lessons), then this wheel's agents,
 * each with its lines newest first and where each came from; every other agent one switch away.
 */
export function LearningsTab({ wheel }: { wheel: string }) {
  const { data, error, loading } = useQuery(() => api.getLearnings(wheel), [wheel]);
  const [all, setAll] = useState(false);
  if (error) return <ErrorBox error={error} />;
  if (loading || !data) return <Loading />;
  const mine = data.agents.filter((a) => a.onWheel);
  const own = data.agents.find((a) => a.kind === "own");
  const shown = all || !mine.length ? data.agents : mine;
  const lessons = shown.reduce((n, a) => n + a.lines.length, 0);
  const every = shown.flatMap((a) => a.lines);
  const passing = every.filter((l) => l.check?.state === "passing").length;
  const proven = every.filter((l) => l.check?.state === "passing" && l.before && l.after).length;
  return (
    <section className="grid min-w-0 gap-4" data-testid="learnings-tab" data-wheel={wheel} data-agents={shown.length}>
      <div className="grid gap-1 rounded-xl border bg-card p-4" data-testid="learnings-answer">
        <p className="text-lg font-medium">
          {own
            ? `${own.lines.length} learned by this one, ${lessons - own.lines.length} by ${shown.length - 1} agent${shown.length - 1 === 1 ? "" : "s"}`
            : `${shown.length} agent${shown.length === 1 ? "" : "s"}, ${lessons} learning${lessons === 1 ? "" : "s"}`}
        </p>
        <p className="text-sm" data-testid="learnings-proven">
          {proven} proven: a passing check and a before and after. {passing} of {lessons} have a passing check.
        </p>
        <p className="text-sm text-muted-foreground">
          {own ? "First what this one learned, then each agent. " : ""}Every agent is born with this chapter. Each wake, and each voice call's build, reads its newest lines first.
        </p>
      </div>
      {mine.length > 0 && (
        <button type="button" className="justify-self-start text-sm text-primary underline-offset-2 hover:underline" onClick={() => setAll((x) => !x)} data-testid="learnings-all">
          {all ? `Only this wheel's ${mine.length}` : `Every agent (${data.agents.length})`}
        </button>
      )}
      <ul className="grid gap-3" data-testid="learnings-agents">
        {shown.map((a) => (
          <li key={a.agent} className="grid min-w-0 gap-2 rounded-xl border bg-card p-4" data-testid="learnings-agent" data-agent={a.agent}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="font-medium">{a.name}</p>
              <p className="text-xs text-muted-foreground">
                {a.kind === "own" ? (
                  <span title={a.file}>Its own learnings · read from {a.file.split(" · ").length} file{a.file.split(" · ").length === 1 ? "" : "s"}</span>
                ) : (
                  <>
                    {a.kind === "voice" ? "Voice agent" : "Persona"} · <code className="break-all">{a.file}</code>
                  </>
                )}
              </p>
            </div>
            {a.lines.length ? (
              <ol className="grid gap-3">
                {a.lines.map((l, i) => (
                  <li key={i} className="grid gap-0.5 text-sm">
                    <span>{l.text}</span>
                    <span className="text-xs text-muted-foreground">
                      {l.at}
                      {l.from ? ` · from ${l.from}` : ""}
                    </span>
                    <Proof l={l} />
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-sm text-muted-foreground">{a.born ? "Nothing learned yet." : "Nothing learned yet; its file is made with its first line."}</p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
