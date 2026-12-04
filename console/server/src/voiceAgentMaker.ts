import crypto from "node:crypto";
import type { DB } from "./db.js";
import { ELEVEN_LLM, agentBody, elevenCalls, webhookTool, type CallLang, type ElevenCalls, type ToolHook } from "./voice/elevenAgent.js";
import { CLINIC_CALL_MAX_S, CLINIC_TOOLS, SALES_TOOLS_EN, clinicAgentName, clinicGreeting, clinicLang, clinicPrompt, salesAgentName, salesGreeting, salesPromptEn, type Clinic, type ClinicCallKind } from "./clinicDemo.js";
import { CLINIC_SETUP_MAX_S, SETUP_TOOLS, setupAgentName, setupGreeting, setupPrompt } from "./clinicSetup.js";
import { oursAgentName, oursGreeting, oursPromptEn } from "./clinicOurs.js";
import { readLearnings, voiceAgentSlug, voiceLearningLines } from "./learnings.js";
import { learnPromptLines } from "./clinicLearn.js";
import { BOSS_CALL_MAX_S, BOSS_TOOLS, bossAgentName, bossGreeting, bossPromptEn } from "./clinicBoss.js";

/**
 * The one way to make a voice agent from a workspace's chapters. Every agent other people call (a practice's
 * receptionist, its set-up call, the sales rep of the two-agent demo, the company's own agent, the Catalan intake) is
 * made here and nowhere else; the owner's own two call agents (Team desk manager, Objective manager) take their
 * chapters per call instead (voice/callChapters.ts).
 *
 *   the workspace's chapters                    the one maker                         the account
 *   ┌──────────────────────────────┐
 *   │ Context   hours, services,   │──┐
 *   │           notes, team        │  │   agentSpec()   ┌───────────────┐  makeVoiceAgent()  ┌──────────────────┐
 *   │ Training  lessons            │──┼──────────────▶  │ name, tags,   │ ─────────────────▶ │ ElevenLabs agent │
 *   │ Customers who called before  │──┤                 │ instructions, │  find by name, or  │ made once, kept  │
 *   │ Remit     its objectives     │──┤                 │ first words,  │  make; same body → │ in step on every │
 *   │ Legal     no audio, 7 days,  │──┘                 │ tools, voice, │  same agent        │ change           │
 *   │           no health asks     │                    │ limits, legal │                    └──────────────────┘
 *   └──────────────────────────────┘                    └───────────────┘
 *
 * Idempotent: the agent is found again by its name (or the id the console kept), and a start brings it in step with
 * the same body, so making it twice changes nothing. A changed chapter changes the spec's hash, and the clinic's door
 * is made again, which brings the agent in step on its next call.
 */

export type AgentRole = ClinicCallKind | "ours" | "intake";

interface ToolDef {
  name: string;
  description: string;
  parameters: { properties?: Record<string, { type: string; description?: string }>; required?: string[] };
}

/** what one agent is, read from its workspace's chapters: everything ElevenLabs is sent, and where its id is kept. */
export interface AgentSpec {
  role: AgentRole;
  /** the workspace the agent is made for, its voice resolved (tests' fake doors read it); none for the intake. */
  workspace: Partial<Clinic>;
  name: string;
  tags: string[];
  lang: CallLang;
  prompt: () => string;
  firstMessage: () => string;
  tools: () => ToolDef[];
  voiceId?: string;
  /** the practice's pick of her pace (ElevenLabs 0.7 to 1.2); unset: ElevenLabs' own. */
  speed?: number;
  maxS: number;
  /** what ends the call (the system end_call tool's description); the language's default when unset. */
  endCall?: string;
  /** the other agent of a two-agent line it may hand the call to. */
  transfers: { agent_id: string; condition: string }[];
  /** the console setting that keeps the agent's id on the account. */
  keptAs: string;
  /** set: its tools are server tools posting to the clinic records server (a phone call has no page to answer
   * a client tool); unset: the page answers them, as before (tests, a console with no public clinic address). */
  hook?: ToolHook;
}

// ---------- Legal chapter: what every agent other people call is made with ----------

/** Legal clearance step 1: a clinic's line keeps no call audio at ElevenLabs and the text of a call
 * only CLINIC_RETENTION_DAYS (the account default was 2 years). The console has the text from the page at the call's
 * end, so nothing here needs ElevenLabs' copy after that. Every clinic agent (receptionist, sales rep, set-up, the
 * Catalan intake) is made with it and brought in step on its next call. */
export const CLINIC_RETENTION_DAYS = 7;
export const CLINIC_PRIVACY = { record_voice: false, delete_audio: true, retention_days: CLINIC_RETENTION_DAYS, delete_transcript_and_pii: false, zero_retention_mode: false, apply_to_existing_conversations: false };

/** the voice model per language of a clinic's line: the low-delay Flash models it launched on, Catalan on v4 Turbo.
 * Catalan stays on Turbo (6 TEST calls a model on copies of the Catalan intake agent): full v4 sounds more
 * Catalan but answered in 1.66 s at the middle, 4 of 18 answers past 2 s, against Turbo's 0.96 s and none past 2 s;
 * a receptionist's bar is 1.5 s at the middle and 9 in 10 within 2 s. Retime before a switch with the hosted
 * Catalan timing script (hosted/console/scripts). */
export const CLINIC_TTS_MODEL: Record<CallLang, string> = { en: "eleven_flash_v2", es: "eleven_flash_v2_5", ca: "eleven_v4_turbo" };

/** the agent as made on the account: Spanish, multilingual voice, end_call only on a goodbye, a short call, no
 * overrides (the public page can never change what it says) and signed links only. */
export function clinicAgentBody(c: Pick<Clinic, "voiceId"> & { lang?: Clinic["lang"]; speed?: number }, maxS: number = CLINIC_CALL_MAX_S, endCall = "Termina la llamada cuando la persona se despide, después de una despedida corta y sin hacer ninguna pregunta.", transfers: { agent_id: string; condition: string }[] = [], hook?: ToolHook) {
  if (c.lang === "en" && endCall.startsWith("Termina")) endCall = "End the call when the person says goodbye, after a short goodbye and without asking anything.";
  return (prompt: string, firstMessage: string, tools: Parameters<typeof agentBody>[2], name?: string, tags?: string[], lang: CallLang = "es") => {
    const b = agentBody(prompt, firstMessage, tools, name, tags, c.lang === "en" ? "en" : lang === "en" ? "es" : lang);
    // the clinic line keeps ElevenLabs' own pace and turn taking (the desk calls' slower pace is the owner's)
    delete (b.conversation_config.tts as { speed?: number }).speed;
    // ...unless the practice picked her pace on EpicDesk's Voice agents chapter
    if (typeof c.speed === "number") (b.conversation_config.tts as { speed?: number }).speed = Math.min(1.2, Math.max(0.7, c.speed));
    delete (b.conversation_config.turn as { turn_eagerness?: string }).turn_eagerness;
    const agent = b.conversation_config.agent;
    // the model every clinic voice thinks with, pinned here, never the account's default: the same model as the owner's
    // call agents, tested daily on one voice of each kind by the routine tool test
    (agent.prompt as { llm?: string }).llm = ELEVEN_LLM;
    // a tool runs on our server when the agent has a hook (a phone call works with no browser), else the page answers it
    agent.prompt.tools = agent.prompt.tools.map((t: any) =>
      t.type === "system" ? { ...t, description: endCall } : hook ? webhookTool({ name: t.name, description: t.description, parameters: t.parameters }, hook) : { ...t, response_timeout_secs: 20 },
    ) as typeof agent.prompt.tools;
    // the two-agent demo: each agent may hand the call to the other, who answers in its own voice
    if (transfers.length)
      (agent.prompt.tools as unknown[]).push({
        type: "system",
        name: "transfer_to_agent",
        description: "Hand the call to the other agent on this line, as your instructions say.",
        params: { system_tool_type: "transfer_to_agent", transfers: transfers.map((t) => ({ ...t, delay_ms: 0, enable_transferred_agent_first_message: true })) },
      });
    return {
      ...b,
      conversation_config: {
        ...b.conversation_config,
        // a clinic's line keeps the model it was tested on (only the owner's own calls moved to Eleven v4 Turbo)
        tts: { ...b.conversation_config.tts, model_id: CLINIC_TTS_MODEL[b.conversation_config.agent.language as CallLang] ?? CLINIC_TTS_MODEL.es, ...(c.voiceId ? { voice_id: c.voiceId } : {}) },
        conversation: { max_duration_seconds: maxS },
      },
      platform_settings: { auth: { enable_auth: true }, overrides: { conversation_config_override: { agent: { prompt: { prompt: false }, first_message: false, language: false } } }, privacy: CLINIC_PRIVACY },
    } as unknown as ReturnType<typeof agentBody>;
  };
}

// ---------- the spec: one agent read from its workspace's chapters ----------

/**
 * A practice's agent of one kind, from its file (Context: hours, services, notes, team; Training: its lessons;
 * Customers: whether it remembers callers; Remit: its objectives from the set-up call) and the Legal chapter above.
 * `reception` is the company's own agent when the file has `ours`. `other`: the id of the other agent of a two-agent line.
 */
export function clinicAgentSpec(c: Clinic, kind: ClinicCallKind = "reception", other?: string, hook?: (role: AgentRole) => ToolHook | undefined): AgentSpec {
  // boss mode: a second agent with the receptionist's name, voice and practice facts, talking to the owner
  // and driving the inbox screen with its page's client tools; no hand-over, its own id kept apart
  if (kind === "boss" && c.boss)
    return {
      role: "boss",
      workspace: c,
      name: bossAgentName(c),
      tags: ["clinic-boss", c.slug],
      lang: clinicLang(c),
      prompt: () => [bossPromptEn(c), ...voiceLearningLines(readLearnings(voiceAgentSlug(c.slug, "boss")), "en")].join("\n"),
      firstMessage: () => bossGreeting(c),
      tools: () => BOSS_TOOLS as any,
      voiceId: c.voiceId,
      maxS: BOSS_CALL_MAX_S,
      endCall: "End the call when your boss says goodbye, after a short goodbye and without asking anything.",
      transfers: [],
      keptAs: `eleven_clinic_boss_${c.slug}_agent_id`,
    };
  const setup = kind === "setup";
  const sales = kind === "sales" && !!c.rep && !!c.sales;
  // the company's own agent: one agent, our own, in its person's cloned voice; no receptionist, no hand-over
  const ours = !setup && !sales && !!c.ours && !!c.sales;
  const role: AgentRole = setup ? "setup" : sales ? "sales" : ours ? "ours" : "reception";
  const transfers =
    other && c.rep && !setup
      ? [{ agent_id: other, condition: sales ? `They want to try ${c.receptionist ?? "the receptionist"} again.` : `They want the offer, the price or how it works explained, or insist on talking to ${c.rep.name}, the sales rep.` }]
      : [];
  const workspace: Clinic = sales ? { ...c, voiceId: c.rep!.voiceId } : ours ? { ...c, voiceId: c.ours!.voiceId ?? c.voiceId } : c;
  // its Learnings chapter : what it learned from earlier calls rides in its instructions, so a new line is a
  // changed spec (specHash) and the next call's agent is brought in step with it
  const learned = voiceLearningLines(readLearnings(voiceAgentSlug(c.slug, role)), clinicLang(c));
  // a receptionist proposes what she should learn (propose_learning); the practice checks it before it reaches her
  // Learnings, read just above (clinicLearn.ts)
  const prompt = [setup ? setupPrompt(c) : sales ? salesPromptEn(c) : ours ? oursPromptEn(c) : clinicPrompt(c), ...(role === "reception" ? learnPromptLines(c) : []), ...learned].join("\n");
  return {
    role,
    workspace,
    name: setup ? setupAgentName(c) : sales ? salesAgentName(c) : ours ? oursAgentName(c) : clinicAgentName(c),
    tags: [setup ? "clinic-setup" : sales ? "clinic-sales-rep" : ours ? "clinic-ours" : "clinic-receptionist", c.slug],
    lang: clinicLang(c),
    prompt: () => prompt,
    firstMessage: () => (setup ? setupGreeting(c) : sales ? salesGreeting(c) : ours ? oursGreeting(c) : clinicGreeting(c)),
    tools: () => (setup ? SETUP_TOOLS : sales || ours ? SALES_TOOLS_EN(c) : CLINIC_TOOLS(c)) as any,
    voiceId: workspace.voiceId,
    ...(role === "reception" && typeof c.speed === "number" ? { speed: c.speed } : {}),
    maxS: setup ? CLINIC_SETUP_MAX_S : CLINIC_CALL_MAX_S,
    transfers,
    keptAs: setup ? `eleven_clinic_setup_${c.slug}_agent_id` : sales ? `eleven_clinic_sales_${c.slug}_agent_id` : `eleven_clinic_${c.slug}_agent_id`,
    // the receptionist's, our own agent's and the sales rep's tools run on the server; the set-up call's
    // stay on its private page, which shows what they make, and boss mode's drive the inbox screen, so they stay there
    ...(!setup && hook?.(role) ? { hook: hook(role) } : {}),
  };
}

/** what decides a door: a change here is a changed chapter, so the agent is brought in step. */
export const specHash = (s: AgentSpec) =>
  crypto
    .createHash("sha256")
    .update(JSON.stringify([s.name, s.tags, s.lang, s.prompt(), s.firstMessage(), s.voiceId ?? "", s.maxS, s.endCall ?? "", s.transfers, s.keptAs, ...(typeof s.speed === "number" ? [`speed ${s.speed}`] : []), ...(s.hook ? [s.hook.url("*"), crypto.createHash("sha256").update(s.hook.key).digest("hex").slice(0, 8)] : [])]))
    .digest("hex")
    .slice(0, 12);

/** the whole body the agent is made and kept with (the same one makeVoiceAgent sends). */
export const specBody = (s: AgentSpec, name: string = s.name) =>
  clinicAgentBody({ voiceId: s.voiceId, lang: s.workspace.lang, ...(typeof s.speed === "number" ? { speed: s.speed } : {}) }, s.maxS, s.endCall, s.transfers, s.hook)(s.prompt(), s.firstMessage(), s.tools() as Parameters<typeof agentBody>[2], name, s.tags, s.lang);

// ---------- the maker ----------

/** the agent on the account for this spec: found again by its name or kept id, else made; each start brings it in
 * step with the spec's body. Its id is kept in the console's voice settings under `keptAs`. */
export function makeVoiceAgent(s: AgentSpec, d: { db: DB; key: () => Promise<string | undefined>; f?: typeof fetch }): ElevenCalls {
  return elevenCalls({
    f: d.f,
    name: s.name,
    tags: s.tags,
    key: d.key,
    prompt: s.prompt,
    firstMessage: s.firstMessage,
    tools: s.tools,
    body: clinicAgentBody({ voiceId: s.voiceId, lang: s.workspace.lang, ...(typeof s.speed === "number" ? { speed: s.speed } : {}) }, s.maxS, s.endCall, s.transfers, s.hook),
    knownLang: s.lang,
    known: {
      get: () => (d.db.prepare("SELECT value FROM voice_settings WHERE key = ?").get(s.keptAs) as { value: string } | undefined)?.value,
      set: (id) => void d.db.prepare("INSERT INTO voice_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(s.keptAs, id),
    },
  });
}
