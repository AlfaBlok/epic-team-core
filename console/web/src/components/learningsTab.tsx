import { api } from "@/api";
import { ErrorBox, Loading } from "@/components/common";
import { useQuery } from "@/lib/data";
import { useState } from "react";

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
  const shown = all || !mine.length ? data.agents : mine;
  const lessons = shown.reduce((n, a) => n + a.lines.length, 0);
  return (
    <section className="grid min-w-0 gap-4" data-testid="learnings-tab" data-wheel={wheel} data-agents={shown.length}>
      <div className="grid gap-1 rounded-xl border bg-card p-4" data-testid="learnings-answer">
        <p className="text-lg font-medium">
          {shown.length} agent{shown.length === 1 ? "" : "s"}, {lessons} learning{lessons === 1 ? "" : "s"}
        </p>
        <p className="text-sm text-muted-foreground">
          Every agent is born with this chapter. Each wake, and each voice call's build, reads its newest lines first.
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
                {a.kind === "voice" ? "Voice agent" : "Persona"} · <code className="break-all">{a.file}</code>
              </p>
            </div>
            {a.lines.length ? (
              <ol className="grid gap-1.5">
                {a.lines.map((l, i) => (
                  <li key={i} className="grid gap-0.5 text-sm">
                    <span>{l.text}</span>
                    <span className="text-xs text-muted-foreground">
                      {l.at}
                      {l.from ? ` · from ${l.from}` : ""}
                    </span>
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
