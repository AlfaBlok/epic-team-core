import { useEffect, useState } from "react";
import { useCallDock } from "@/voice/CallPanel";
import { setOnboardingLeads } from "@/lib/onboardingLeads";
import { deskVoiceBase } from "@/voice/deskBase";
import { whoAnswers } from "@/voice/whoAnswers";

export { useOnboardingLeads } from "@/lib/onboardingLeads";

/**
 * (his strategy call, call_910685a3, 27 Nov: "we should kind of guide the user towards a button at the beginning";
 * "Hey, I'm here to assist you on your onboarding ... if you have, like, 10 minutes or so"): a new EpicTeam workspace's Home
 * opens on one Call button. (the owner, 29 Nov: "I have the team desk manager, and I have the objective
 * manager"): that button is the workspace's Team desk manager, whose call runs the onboarding while the workspace is new
 * (its desk call's state read says `onboarding.due`), never a third person to call. It asks for their one objective and
 * writes it here with its first key result; the card shows until the workspace has an objective of its own (and its
 * Bitwarden, where the call walks it), or while its call is on. While it leads, no other Call shows on Home.
 */
export function OnboardingCall({ world, onWritten }: { world: string; onWritten?: () => void }) {
  const base = deskVoiceBase(world);
  const who = whoAnswers.teamDesk(base);
  const [due, setDue] = useState<boolean | undefined>();
  // once the first objective is written, the same call walks their Bitwarden by invite until it is given
  const [next, setNext] = useState<string | undefined>();
  const call = useCallDock({
    base,
    callee: who.callee,
    name: who.name,
    label: `Call ${who.name}`,
    where: who.name,
    wide: true,
    hideUnavailable: true,
    state: async () => {
      try {
        const r = await fetch(`${base}/state`);
        if (!r.ok) return setDue(false), undefined;
        const s = await r.json();
        setDue(!!s.onboarding?.due);
        setNext(typeof s.onboarding?.next === "string" ? s.onboarding.next : undefined);
        return s;
      } catch {
        setDue(false);
        return undefined;
      }
    },
    onEnded: onWritten,
  });
  const shown = call.onCall || (!!due && !!call.button);
  useEffect(() => {
    setOnboardingLeads(shown);
    return () => setOnboardingLeads(false);
  }, [shown]);
  if (!shown) return null;
  return (
    <section className="grid min-w-0 gap-3 rounded-md border px-4 py-4 sm:px-5" data-testid="onboarding-call" aria-label="Start with a call">
      <div className="grid min-w-0 gap-1">
        {next === "bitwarden" ? (
          <>
            <h1 className="text-xl font-semibold leading-tight tracking-tight sm:text-2xl">Give your workspace its Bitwarden</h1>
            <p className="text-sm text-muted-foreground" data-testid="onboarding-call-answer">
              Your Team desk manager walks you through inviting your team to one collection of your Bitwarden. Your master password stays yours.
            </p>
          </>
        ) : (
          <>
            <h1 className="text-xl font-semibold leading-tight tracking-tight sm:text-2xl">Start with a call</h1>
            <p className="text-sm text-muted-foreground" data-testid="onboarding-call-answer">
              Your Team desk manager sets up your workspace with you: your one objective and its first key result, written here. Ten minutes, or as long as you like.
            </p>
          </>
        )}
      </div>
      {!call.onCall && <div data-testid="onboarding-call-button">{call.button}</div>}
      {call.onCall && call.bar}
      {call.onCall && call.live && <ol className="grid gap-2">{call.live}</ol>}
    </section>
  );
}
