import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * The autonomy dial. The owner's chat, 10 Dec 23:30Z: "I want to start with me doing 80 of direction you do 20
 * suggestion action ... Can we have this setting in the ui? I think we went too fast into autonomy." One setting: how much
 * the team starts without him. The server keeps it in the repo (docs/blueprint/autonomy.json, one commit per turn); every
 * wake and worker start reads it. 80/20 is the default.
 */
export interface AutonomyStep {
  id: string;
  his: number;
  team: number;
  label: string;
  starts: string;
  suggests: string;
}
export interface AutonomyView {
  setting: string;
  since?: string;
  by?: string;
  settings: AutonomyStep[];
}

const defaultLoad = async (): Promise<AutonomyView | undefined> => {
  try {
    const r = await fetch("/api/autonomy");
    return r.ok ? ((await r.json()) as AutonomyView) : undefined;
  } catch {
    return undefined;
  }
};
const defaultSave = async (setting: string): Promise<AutonomyView> => {
  const r = await fetch("/api/autonomy", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ setting }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error?.message ?? `could not save (${r.status})`);
  return j as AutonomyView;
};

export function AutonomyDial(props: { load?: () => Promise<AutonomyView | undefined>; save?: (setting: string) => Promise<AutonomyView> }) {
  const [v, setV] = useState<AutonomyView | undefined>();
  const [err, setErr] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const load = props.load ?? defaultLoad;
  const save = props.save ?? defaultSave;
  useEffect(() => {
    void load().then(setV);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!v) return null;
  const now = v.settings.find((s) => s.id === v.setting) ?? v.settings[0];
  const pick = async (id: string) => {
    if (id === v.setting || busy) return;
    setBusy(true);
    setErr(undefined);
    try {
      setV(await save(id));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section id="autonomy" className="mt-6 scroll-mt-20" data-testid="autonomy-dial">
      <h2 className="mb-1 text-[15px] font-semibold">How much the team starts on its own</h2>
      <p className="mb-3 text-sm text-muted-foreground" data-testid="autonomy-now">
        Now {now.his}/{now.team}: your direction / team suggestions{v.since ? `, since ${v.since}` : ""}.
      </p>
      <fieldset className="divide-y rounded-xl border bg-card" disabled={busy}>
        <legend className="sr-only">Autonomy dial</legend>
        {v.settings.map((s) => {
          const on = s.id === v.setting;
          return (
            <label
              key={s.id}
              className={cn("flex cursor-pointer items-start gap-3 px-4 py-3 max-sm:min-h-11", on && "bg-accent/40")}
              data-testid={`autonomy-${s.id}`}
            >
              <input type="radio" name="autonomy" className="mt-1 accent-current" checked={on} onChange={() => void pick(s.id)} />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-sm font-medium tabular-nums">
                    {s.his}/{s.team}
                  </span>
                  <span className="text-sm">{s.label}</span>
                </span>
                <span className="mt-0.5 block text-xs text-muted-foreground">{s.starts}</span>
                <span className="block text-xs text-muted-foreground">{s.suggests}</span>
              </span>
            </label>
          );
        })}
      </fieldset>
      {err && (
        <p className="mt-2 text-xs text-destructive" data-testid="autonomy-error">
          {err}
        </p>
      )}
    </section>
  );
}
