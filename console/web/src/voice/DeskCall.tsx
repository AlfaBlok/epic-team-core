import { useCallDock } from "./CallPanel";
import { whoAnswers } from "./whoAnswers";
import { useOnboardingLeads } from "@/lib/onboardingLeads";

/**
 * The Team desk manager's Call on his global inbox (the owner, 29 Nov, vn_812a5e3d: "when I'm on my global inbox, I have
 * another way to make a phone call. That's it, bro. I have the team desk manager, and I have the objective manager").
 * The same person and routes as the Team desk chat's Call (whoAnswers.teamDesk); the call bar and its live lines show here
 * while it is on. Only where it can call: no greyed button. One of the two Calls in each app (root L-102).
 */
export function DeskCall({ home = false }: { home?: boolean } = {}) {
  const who = whoAnswers.teamDesk();
  const call = useCallDock({
    base: who.base,
    callee: who.callee,
    name: who.name,
    label: `Call ${who.name}`,
    where: who.name,
    wide: true,
    hideUnavailable: true,
    hint: "All your objectives, what is red and what waits on you. In English or Spanish.",
  });
  // a new workspace's Home card holds its one Call while it leads
  const leads = useOnboardingLeads();
  if (leads || (!call.button && !call.onCall)) return null;
  if (home)
    // Call first (his WhatsApp note e-c1791e, 28 Nov: "Why are we not call first? ... Having my phone in my pocket and being
    // able to talk, that would be so cool"): Home, his first screen, opens on this one tap to the Team desk manager.
    // The same call as the inbox's and the chat's (whoAnswers.teamDesk), started and kept on this page, in the app he is in.
    return (
      <section className="mb-6 grid min-w-0 max-w-3xl gap-2" data-testid="home-desk-call" aria-label={`Call the ${who.name}`}>
        {!call.onCall && call.button && (
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 phone:[&>span]:w-full phone:[&_[data-testid=call-start-compact]]:h-14 phone:[&_[data-testid=call-start-compact]]:flex-1 phone:[&_[data-testid=call-start-compact]]:text-base">
            {call.button}
            <span className="text-sm text-muted-foreground">Talk to your {who.name}: all your objectives, hands free.</span>
          </div>
        )}
        {call.onCall && call.bar}
        {call.onCall && call.live && <ol className="grid gap-2">{call.live}</ol>}
      </section>
    );
  return (
    <div className="mb-4 grid min-w-0 gap-2" data-testid="inbox-desk-call">
      {!call.onCall && call.button && (
        <span className="inline-flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {call.button}
          <span>All your objectives, and it passes your words to the Team desk.</span>
        </span>
      )}
      {call.onCall && call.bar}
      {call.onCall && call.live && <ol className="grid gap-2">{call.live}</ol>}
    </div>
  );
}
