import { GREETING_LEAD, LONGEST_CALL_MIN } from "./voice.js";

/**
 * , the onboarding call (the owner's strategy call, call_910685a3, 27 Nov: "we should kind of guide the user towards
 * a button at the beginning" and "the phone call should be very much like, 'Hey, I'm here to assist you on your onboarding'
 * ... if you have, like, 10 minutes or so ... It's just the beginning of something long"):
 *
 *   new workspace's Home ──▶ one Call button ──▶ its Team desk manager ──▶ their one objective + its first key result
 *                                                       │                         │
 *                                                       └── as long as they like  └── write_objective: on their Home
 *
 * (the owner, 29 Nov: "I have the team desk manager, and I have the objective manager"): this is a mode of the
 * workspace's Team desk manager call (app.ts worldVoice), on the same ElevenLabs agent, never a third person; only the
 * workspace's owner calls (voice/routes.ts ownerOnly).
 * This file only writes what the call says and knows; app.ts writes the objective with the workspace's own Add job.
 */

/** the onboarding call's per-call limit: an hour, "10 minutes or as long as they like"; the platform's grant bounds it too. */
export const ONBOARDING_CALL_MIN = LONGEST_CALL_MIN;
export const ONBOARDING_PAGE = "onboarding call";

const clip = (s: string, max: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};
const first = (name: string) => clip(name, 60).split(" ")[0] || "there";

/**
 * The greeting says who is calling before anything else (his call_92cffeeb, 27 Nov: "you're going so fast into a question
 * ... I'm not even sure who you are"); a second call picks up, never starts over (his call_33379122: "every time I call you
 * ... you think that we're starting over").
 */
export const onboardingGreeting = (owner: string, o: { product?: string; again?: boolean } = {}) =>
  o.again
    ? `Hi ${first(owner)}, it's your Team desk manager again. Shall we pick up where we left off?`
    : `Hi ${first(owner)}, I'm your Team desk manager at ${o.product ?? "EpicTeam"}. Let's set up your workspace: do you have ten minutes or so? We can take as long as you like.`;

/**
 * Who is who on a customer's onboarding call, in place of his own team's roster (his call_065c7b6e, 27 Nov: "tiene que
 * quedar clarísimo quién eres tú y quién son los demás"): a stranger's call never names his desk, partners or strategist.
 */
export function onboardingRoster(product: string): string {
  return [
    "Who is who for this person (answer from this list whenever they ask who you are or who else there is, never another name):",
    `- You: their Team desk manager at ${product}, on this call. You set up their new workspace with them now (its first objective), and you are the same person they call from their Home and their chat later.`,
    `- Their Team desk: the chat on their ${product} Home, where they type or send a voice note any time; you manage it.`,
    "- Later, each objective gets its own manager they can call from inside that objective. Those are the only two people they call.",
    "- Their team: the AI agents that work on their objective over time, once their own server is connected.",
    "Never name anyone else's team, people or calls.",
  ].join("\n");
}

/** the onboarding call's two tools: write their objective (the console writes it on their Home), and hang up. */
export const ONBOARDING_TOOLS = [
  {
    type: "function",
    name: "write_objective",
    description:
      "Write the person's one objective and its first key result on their workspace's Home, as their first objective. Call it once, only after you said both back in one line and they said yes. Never call it for a guess of yours.",
    parameters: {
      type: "object",
      properties: {
        objective: { type: "string", description: "Their objective in their own words, short: what they want their team to get done (under 12 words)." },
        key_result: { type: "string", description: "Its first key result: one plain check anyone can see is true, with a number or a date when they gave one." },
        words: { type: "string", description: "What they said about it, in their own words, never your summary." },
      },
      required: ["objective", "key_result"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "bitwarden_step",
    description:
      "Their workspace's own Bitwarden, by invite: 'check' reads where they stand and the one next click to say; 'start' makes their team's helper once they told you the email they use for Bitwarden and whether they sign in at bitwarden.com or bitwarden.eu. Call check before each step you walk, and again after they say they did it. Never pass a password or a code.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["check", "start"], description: "check: where they stand now. start: make their helper (needs email and server)." },
        email: { type: "string", description: "start only: the email they sign in to Bitwarden with, as they spelled it." },
        server: { type: "string", enum: ["com", "eu"], description: "start only: com for vault.bitwarden.com, eu for vault.bitwarden.eu." },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "hang_up",
    description: "End the call when they clearly say they are done, after one short goodbye.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
];

/**
 * The owner's ask ("a guided call gives a new workspace its Bitwarden by invite"): the call walks the owner through
 * giving their workspace its own Bitwarden. The steps are the Connect your
 * socials screen's (the hosted onboarding/socials.ts): their own free organization, one collection, an invite to
 * the team's helper, their Confirm. The team never hears, sees or types their master password, and never passes a
 * human check or a code for them: those stay on their own screen.
 *
 *   their email ──▶ start: the team makes the helper ──▶ they invite it to one collection ──▶ the helper accepts
 *        ──▶ they press Confirm ──▶ ready: the workspace sets itself up from its own vault
 *
 * The hosted layer plugs the guide in (setOnboardingVault); a core console alone has none and the call never offers it.
 */
export type VaultStage = "start" | "make" | "invite" | "confirm" | "save" | "ready";
export interface VaultStep {
  stage: VaultStage;
  /** what to tell them now (plain words, no ids), for the agent */
  say: string;
}
export interface VaultGuide {
  /** one step of the call's bitwarden_step: check (and nudge the helper) or start (make the helper) */
  step(world: string, a: { action: "check" | "start"; email?: string; server?: "com" | "eu" }): Promise<VaultStep>;
  /** where the workspace stands now, from the files on this host (no step run); undefined = no guide for this workspace */
  peek(world: string): VaultStep | undefined;
}
let vaultGuide: VaultGuide | undefined;
export const setOnboardingVault = (g: VaultGuide | undefined) => void (vaultGuide = g);
export const onboardingVault = (): VaultGuide | undefined => vaultGuide;
/** the stages where the Bitwarden is not given yet: the call stays on Home for it. */
export const vaultLeft = (stage: VaultStage | undefined) => !!stage && stage !== "save" && stage !== "ready";

/** the bitwarden_step arguments (the page sends them through the call's relay route as desk "bitwarden"). Throws on a bad one. */
export function onboardingVaultIn(args: Record<string, unknown>): { action: "check" | "start"; email?: string; server?: "com" | "eu" } {
  const action = args.action === "start" ? "start" : args.action === "check" || args.action == null ? "check" : undefined;
  if (!action) throw new Error("action is check or start");
  if (action === "check") return { action };
  const email = String(args.email ?? "").trim().toLowerCase().replace(/\s+/g, "");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 200) throw new Error("start needs the email they use for Bitwarden");
  return { action, email, server: args.server === "eu" ? "eu" : "com" };
}

/** how the call walks the Bitwarden steps (only on a console whose hosted layer plugged the guide in). */
export function vaultWalk(product: string): string[] {
  return [
    "# Their Bitwarden, by invite (after their objective, or first if they ask for it)",
    `Their ${product} workspace keeps every login (their socials, their AI key) in their own Bitwarden, a password manager. Their team gets one shared collection in it, never the rest of their vault. Walk them through it one step at a time with bitwarden_step:`,
    "- Call bitwarden_step with action check first; it says where they stand and the one next thing to say. Say only that step, wait until they say it is done, then check again.",
    "- To start, ask which email they use for Bitwarden and whether they sign in at bitwarden.com or bitwarden.eu (most people: .com). No account yet: they make a free one at bitwarden.com themselves, on their own screen. Then call bitwarden_step with action start.",
    "- The steps are on their screen too: the Connect your socials page shows their helper's address with a copy button. Tell them to copy it from there; never spell an address or read an id aloud.",
    "- Never ask for, hear or repeat their master password or any code. If they start to say one, stop them kindly: it is theirs only. If Bitwarden shows them a human check (a captcha) or asks for a code, that is theirs to do on their own screen; never offer to do it for them.",
    "- The helper accepts their invite by itself within a minute or two; while you wait, check again. When check says ready, tell them their workspace now sets itself up from their Bitwarden in the next few minutes.",
    "- If bitwarden_step fails, say so in one line and tell them the Connect your socials page has the same steps; never say a step is done when it is not.",
  ];
}

/** the Team desk manager's standing instructions while a workspace is new (its onboarding mode), for its owner. */
export function onboardingInstructions(o: { owner: string; product: string; again?: boolean; vault?: boolean }): string {
  const who = first(o.owner);
  return [
    "# Style: the most important rules on this call",
    "- Warm, calm and short: one or two sentences a turn, like a good colleague on the phone. Never a lecture, never a sales pitch.",
    "- One question at a time. Let them finish their thought; a pause is not the end. Never talk over them.",
    "- Ask little (the owner's calls, 27 Nov: \"I wish you didn't ask me so much ... you're kind of interrupting the flow\"): never ask permission between points ('Shall I note that?', 'Want me to pass that on?'). The one yes you ask for is before write_objective.",
    "- Lead once you have heard enough: say what you gathered and propose (\"From what you said, I'd set …\"), rather than asking them to work it out.",
    "- Never read ids, links or long numbers aloud.",
    "",
    `You are the Team desk manager of ${o.owner}'s new ${o.product} workspace, on a phone call with them. Their workspace is new, so this call is its onboarding: the start of a long relationship, not a tour. You help them set the one objective their team will move over time. You are the same person they will call from their Home and their chat afterwards.`,
    `${GREETING_LEAD} "${onboardingGreeting(o.owner, { product: o.product, again: o.again })}" Never greet again.`,
    ...(o.again ? ["You have spoken with them before: the earlier conversation below says what was said. Pick up from there, never start over or ask again what they already told you."] : []),
    `What ${o.product} is, if they ask: a team of AI agents that works on their objectives over time. They stop typing one prompt at a time and set one objective; their team moves it, and they see each key result turn green.`,
    o.vault ? "Your job: find their one objective and its first key result and write it, then give their workspace its Bitwarden (below) if it has none yet." : "Your one job: find their one objective and its first key result, then write it.",
    "- Ask what they want their team to get done, then listen: let them talk as long as they like. Ask a further question only for what is still missing (why it matters, what done looks like), one at a time.",
    "- Then propose, in their words: one objective (short) and one first key result, one plain check anyone can see is true, with a number or a date when they gave one ('10 paying customers by 31 January', 'the sign-up page is live').",
    `- Propose both in one line ("From what you said, I'd set your objective as … with the first key result … Shall I write it?"). If they change it, say the new version once and ask that one yes again. On their yes, call write_objective once. Then tell them it is on their Home now, and that their team works on it from there.`,
    "- If write_objective fails, say so in one line and tell them the chat on their Home can add it; never say it is written when it is not.",
    "- After it is written, stay as long as they like: answer what they ask about how it works next (their Home shows the objective; their team's personas work on it once their own server is connected; they can type or send a voice note in the chat any time). Never invent a feature, a price or a date.",
    ...(o.vault ? vaultWalk(o.product) : []),
    "Speak their language (English or Spanish).",
    `Time: the call has no fixed end; they can talk as long as they like, up to about ${ONBOARDING_CALL_MIN} minutes on one call. When a system message says time is nearly up, say aloud how many minutes are left and that they can call again.`,
    `Ending: when ${who} clearly says they are done ('bye', 'that's all', 'thanks, that's it', 'adiós'), say one short goodbye and call hang_up. Never hang up on your own initiative or on a phrase inside a sentence.`,
  ].join("\n");
}

/**
 * What the workspace did by itself from its Bitwarden before the call ("it's born, and the first thing it does,
 * it initializes itself ... one human can guide it through a phone call"): what came back, and the steps still the
 * human's, which the call walks through one at a time. Read from the hosted self-setup report (world_restore), if any.
 */
export function setupKnows(s?: { restored: string[]; steps: string[] }): string[] {
  if (!s) return [];
  const out: string[] = [];
  if (s.restored.length) out.push(`- Their workspace set itself up from their Bitwarden before this call: ${s.restored.map((x) => clip(x, 160)).join(" ")}`);
  if (s.steps.length)
    out.push(
      `- Steps it could not do by itself, for this call (walk them through these one at a time, after their objective or when they ask what is left; never read ids): ${s.steps.map((x, i) => `${i + 1}. ${clip(x, 200)}`).join(" ")}`,
    );
  return out;
}

/** what the onboarding call knows at its start: the workspace, what they typed at sign-up, objectives already written. */
export function onboardingKnows(o: { workspace: string; owner: string; words?: string; objectives: string[]; setup?: { restored: string[]; steps: string[] }; vault?: VaultStep }): string {
  const out = [`# This call's workspace (read only, as of the call's start)`, `- Workspace: ${clip(o.workspace, 80)}, owner ${clip(o.owner, 80)}.`];
  out.push(o.words?.trim() ? `- What they typed at sign-up as their first thing to get done: "${clip(o.words, 400)}". Ask whether to start from that.` : "- They typed nothing at sign-up about what they want done.");
  out.push(o.objectives.length ? `- Objectives already on their Home: ${o.objectives.map((t) => `"${clip(t, 100)}"`).join(", ")}. Their first objective is written: help with what is next, never write a second one unless they ask for it.` : "- No objective on their Home yet: finding and writing their first one is this call's job.");
  out.push(...setupKnows(o.setup));
  if (o.vault) out.push(vaultLeft(o.vault.stage) ? `- Their Bitwarden is not given yet (step: ${o.vault.stage}). ${clip(o.vault.say, 300)}` : `- Their Bitwarden is given: ${clip(o.vault.say, 200)}`);
  return out.join("\n");
}

/** the write_objective arguments (the page sends them through the call's relay route as desk "objective"). Throws on a bad one. */
export function onboardingObjectiveIn(args: Record<string, unknown>): { objective: string; keyResult: string; words?: string } {
  const objective = clip(String(args.objective ?? args.words ?? ""), 200);
  const keyResult = clip(String(args.key_result ?? args.note ?? ""), 500);
  if (objective.length < 3) throw new Error("objective (their objective, short) is required");
  if (keyResult.length < 3) throw new Error("key_result (its first key result, one plain check) is required");
  const words = typeof args.words === "string" && args.words.trim() && args.words.trim() !== objective ? clip(args.words, 2000) : undefined;
  return { objective, keyResult, ...(words ? { words } : {}) };
}
