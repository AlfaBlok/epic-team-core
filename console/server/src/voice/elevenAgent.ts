import { VoiceError } from "./voice.js";

/**
 * Voice calls through ElevenLabs Agents (the owner asked for calls back on through ElevenLabs, and gave the key Agents
 * write access). Calls had been switched off because OpenAI's realtime
 * voice cost money; ElevenLabs runs on the grant's credits.
 *
 *   Call button ──▶ console: find or make the one desk agent ──▶ a signed call link (15 min, one call)
 *        │                                                            │
 *        └──────────── browser talks to the agent over that link ◀─────┘
 *                      (the console's prompt, briefing and tools; the key never leaves the console)
 *
 * The agent is made once on the account (found again by its name), with every tool the desk's call uses as a client tool
 * the page answers through the console's own call routes, and the prompt and first line overridable per call, so each
 * call still gets the console's instructions, briefing, inbox and earlier conversation.
 */

/**
 * The agents on the ElevenLabs account (the owner, 29 Nov, vn_812a5e3d: "I have the team desk manager, and I have the
 * objective manager. These are the two types of people I can call"; vn_c3c3c2e5: "I only want to see the live ones"):
 * one Team desk manager and one Objective manager, each in English and Spanish, shared by both apps (each call's own
 * instructions say which app, which objective and who answers). Every console door of his calls uses one of the two;
 * the product lines (a clinic's receptionist, a new workspace's onboarding helper) keep their own.
 *
 *   Team desk line, Team desk manager (coach), objectives review  ──▶  "Team desk manager"  (+ " · Español")
 *   an objective's or campaign's call, the social product's, the launch call ──▶  "Objective manager"  (+ " · Español")
 */
export const ELEVEN_AGENT_NAME = "Team desk manager";
export const OBJECTIVE_AGENT_NAME = "Objective manager";
/** the voice that stands in for OpenAI's Marin on this account (video/library/narration.json). */
export const ELEVEN_VOICE_ID = "cgSgspJ2msm6clMCkdW9";
/**
 * the model every call voice speaks with, in every language: Eleven v4 Turbo, ElevenLabs' newest expressive model (the
 * owner, 29 Nov: "on the new expressive stuff on the Turbo v4. And I wanna test the Mini and the Max"). The TEST
 * calls of 29 Nov: v4 Turbo answered 0.57 s after his question (full v4 1.2 s, Flash v2 0.64 s) at the same price a minute.
 */
export const ELEVEN_TTS_MODEL = "eleven_v4_turbo";
/**
 * A call in Spanish (the owner on call_f5516a60, 26 Nov: "creo que estás en la voz inglesa y estás hablando español desde
 * el preset inglés ... estaría bueno si cuando sale ya la llamada puedo escoger el idioma"): its own agent on the account,
 * a native Spain-Spanish voice (Sara Martin 3, the library's conversational Castilian voice), never the English voice
 * reading Spanish. ElevenLabs speaks a non-English agent with a v2.5 model.
 */
export const ELEVEN_VOICE_ID_ES = "gD1IexrzCvsXPHUuT0s3";
export const ELEVEN_TTS_MODEL_ES = ELEVEN_TTS_MODEL;
/**
 * How steady the Spanish voice speaks (0 to 1). The owner on call_065c7b6e (27 Nov): the call voice "sounds like a TV
 * actress in a film, not a normal person". ElevenLabs' default 0.5 lets the voice act; 0.8 keeps it even and plain.
 * The console's PATCH leaves a value it does not send, so the live agents were set once by hand to the same.
 */
export const ELEVEN_STABILITY_ES = 0.8;
/**
 * The longest call (28 Nov, his call_d70ea6cf was cut at 20 minutes mid-thread, on EpicTeam's price): 45 minutes,
 * the agent's own cap and the page's (voice.ts CALL_MAX_MIN); past it the page goes on as a new call on the same topic.
 */
export const ELEVEN_MAX_CALL_S = 45 * 60;
/**
 * A call in Catalan (the owner on call_065c7b6e, 27 Nov: does ElevenLabs speak Catalan? if so, a Catalan offer). The voice
 * check found it: Catalan is listed for Eleven v4 Turbo and v3, a TEST agent set to `ca` was accepted on v4 Turbo and
 * refused on Flash v2.5. The same steady Spanish voice speaks it (the check's TEST sentence), on v4 Turbo.
 */
export const ELEVEN_TTS_MODEL_CA = ELEVEN_TTS_MODEL;
/** the call's language: English or Spanish picked on the call screen (English by default); Catalan for a Catalan line. */
export type CallLang = "en" | "es" | "ca";
export const callLang = (v: unknown): CallLang => (v === "es" ? "es" : "en");
/** the Spanish agent's name on the account: the English one's, marked. */
export const spanishAgentName = (name: string) => `${name} · Español`;
/** the agent's name on the account per language (English is the plain name). */
export const langAgentName = (name: string, lang: CallLang) => (lang === "es" ? spanishAgentName(name) : lang === "ca" ? `${name} · Català` : name);
export const ELEVEN_MODEL_LABEL = "elevenlabs-agents";
/** a desk answer may take a while: the agent waits this long for a client tool's result. */
export const ELEVEN_TOOL_WAIT_S = 120;
/**
 * Seconds of his silence, after the voice has finished, before it checks in once ("Are you still with me?"): the call
 * page's checkInS (voice.ts limits) says it. His call_dab66f00 ("interject rapidly"); 5 s by his card note of 27 Nov:
 * "5 sec enough".
 */
export const ELEVEN_CHECK_IN_S = 5;
/**
 * The ElevenLabs agent's own turn timeout: its longest (ElevenLabs allows 1 to 30). The agent is woken again each time it
 * runs out, so at 5 s it checked in twice in one 40 s silence (a user's call: "I wish you didn't ask
 * me so much"). The page says the one check-in itself (engine.ts elevenTick) and keeps any repeat silent.
 */
export const ELEVEN_TURN_TIMEOUT_S = 30;
/** when the agent stays silent (ElevenLabs' skip_turn): his silence after it already checked in once, never after his words
 * (his call_edd801b7, 29 Nov: the voice answered 133 of its 163 turns with silence, 16 of his 20 long questions among them). */
export const SKIP_TURN_WHEN = "Only when the call clock wakes you and he is still silent after you already asked if he is still with you: say nothing and wait. Never after he spoke: his words always get a reply.";
/**
 * The pace of every desk call voice (his call_edd801b7, 29 Nov: "you are going too fast ... you are jumping into a
 * speech"): ElevenLabs' speech speed a little under normal (it allows 0.7 to 1.2), and a turn taker that waits for the end
 * of his thought, so a long turn of his is one turn the voice answers, not ten pieces it keeps quiet through.
 */
export const ELEVEN_SPEED = 0.9;
export const ELEVEN_TURN_EAGERNESS = "patient";
/**
 * The LLM his own call agents think with (Team desk manager, Objective manager, each language), set here, never left to
 * the account's default. DeepSeek V4.1 Flash now and then writes a tool call as text in its own markup, and ElevenLabs
 * speaks it: his call_e3dcf74d (2 Dec, the House manager) said "<relay_to_desk> <desk>team</desk> … </｜DSML｜ calls>",
 * "<switch_to>" and "<end_call>" aloud and nothing went (vn_679fe4f9); the call page now runs such a tool and tells the
 * voice (engine.ts runSpoken). It stays the model because it calls tools best: the tool test of every tool on his
 * real calls' instructions, twice each, missed 1 of 30 (Gemini 3 Flash 1, Gemini 3.8 Flash 2, Haiku 5.5 6, Gemini 3.5
 * Flash Lite 6, each saying "switching you" or "goodbye" without the call), and it speaks first fastest (0.56 s; Gemini
 * 3.5 Flash Lite 0.79, Haiku 5.5 2.5, Sonnet 5.5 4.1). the routine tool test runs it daily and after each
 * change. The clinic lines (voiceAgentMaker.ts clinicAgentBody) are pinned to the same model and tested the same way.
 */
export const ELEVEN_LLM = "deepseek-v41-flash";
const ownCallAgent = (name: string) => [ELEVEN_AGENT_NAME, OBJECTIVE_AGENT_NAME].some((n) => name === n || name.startsWith(`${n} · `));

interface ToolDef {
  name: string;
  description: string;
  parameters: { properties?: Record<string, { type: string; description?: string }>; required?: string[] };
}

/** One of the console's tools as an ElevenLabs client tool (the page answers it). */
export function clientTool(t: ToolDef) {
  const properties = Object.fromEntries(
    Object.entries(t.parameters?.properties ?? {}).map(([k, p]) => [k, { type: p.type === "integer" ? "number" : p.type, description: p.description ?? k }]),
  );
  return {
    type: "client",
    name: t.name,
    description: t.description.slice(0, 1000),
    parameters: { type: "object", properties, required: t.parameters?.required ?? [] },
    expects_response: true,
    response_timeout_secs: ELEVEN_TOOL_WAIT_S,
  };
}

/** where a server tool posts: the clinic records server's hook for one clinic, signed with that clinic's own key. */
export interface ToolHook {
  /** the https url of one tool's hook, by tool name. */
  url: (tool: string) => string;
  /** the clinic's own key, sent as the x-clinic-hook header (one key per clinic: a leaked key opens one clinic only). */
  key: string;
  /** which of the clinic's agents is calling (reception, sales): sent as a constant, never asked of the caller. */
  role: string;
}

/**
 * One of the console's tools as an ElevenLabs server tool (a webhook): ElevenLabs posts the tool's arguments to our
 * clinic records server itself, so the tool works on any call, a phone line with no browser too. Beside the
 * arguments the body carries, filled by ElevenLabs and never by the caller: the conversation's id (the call it belongs
 * to), the caller's number on a phone call (empty on the web) and which agent calls.
 */
export function webhookTool(t: ToolDef, hook: ToolHook) {
  const properties: Record<string, unknown> = Object.fromEntries(
    Object.entries(t.parameters?.properties ?? {}).map(([k, p]) => [k, { type: p.type === "integer" ? "number" : p.type, description: p.description ?? k }]),
  );
  properties.conversation_id = { type: "string", dynamic_variable: "system__conversation_id" };
  properties.caller = { type: "string", dynamic_variable: "system__caller_id" };
  properties.role = { type: "string", constant_value: hook.role };
  return {
    type: "webhook",
    name: t.name,
    description: t.description.slice(0, 1000),
    response_timeout_secs: 20,
    api_schema: {
      url: hook.url(t.name),
      method: "POST",
      request_headers: { "x-clinic-hook": hook.key },
      request_body_schema: { type: "object", description: `the ${t.name} tool's arguments`, properties, required: [...(t.parameters?.required ?? []), "conversation_id", "role"] },
    },
  };
}

/** an agent's tool on the account differs from the one the console would send: missing, another kind (client or
 * webhook), or a webhook to another address. Only then does a PATCH carry the tools (each carry makes new copies). */
export function toolsDiffer(have: any, want: any[]): boolean {
  const live = new Map<string, any>(((have?.conversation_config?.agent?.prompt?.tools ?? []) as any[]).map((t) => [String(t?.name ?? ""), t]));
  return want.some((t) => {
    const h = live.get(t.name);
    if (!h) return true;
    if (h.type && h.type !== t.type) return true;
    return t.type === "webhook" && (h.api_schema?.url !== t.api_schema?.url || h.api_schema?.request_headers?.["x-clinic-hook"] !== t.api_schema?.request_headers?.["x-clinic-hook"]);
  });
}

/**
 * Several console doors share one agent on the account (ELEVEN_AGENT_NAME, OBJECTIVE_AGENT_NAME): the agent carries the
 * tools of all of them, one copy per name, so no door's update takes away another door's tools.
 */
const sharedTools = new Map<string, Array<() => ToolDef[]>>();
export function shareTools(name: string, tools: () => ToolDef[]): () => ToolDef[] {
  const list = sharedTools.get(name) ?? [];
  if (!list.includes(tools)) list.push(tools);
  sharedTools.set(name, list);
  return () => {
    const seen = new Set<string>();
    return list.flatMap((f) => f()).filter((t) => !seen.has(t.name) && !!seen.add(t.name));
  };
}

/** the agent as made on the account: the base prompt is replaced per call by the console's own instructions. */
/** a voice a call may switch to on the same line (ElevenLabs multi-voice: the agent asks for it with <label>…</label>). */
export type SwitchVoice = { label: string; voice_id: string; description: string };
export function agentBody(prompt: string, firstMessage: string, tools: ToolDef[], name: string = ELEVEN_AGENT_NAME, tags: string[] = ["epicteam", "team-desk"], lang: CallLang = "en", voices: SwitchVoice[] = []) {
  return {
    name,
    tags,
    conversation_config: {
      agent: {
        first_message: firstMessage,
        language: lang,
        prompt: {
          prompt,
          ...(ownCallAgent(name) ? { llm: ELEVEN_LLM } : {}),
          tools: [...tools.filter((t) => t.name !== "hang_up").map(clientTool), { type: "system", name: "end_call", description: "End the call when he clearly says he is done, after one short goodbye.", params: { system_tool_type: "end_call" } }, { type: "system", name: "skip_turn", description: SKIP_TURN_WHEN, params: { system_tool_type: "skip_turn" } }],
        },
      },
      tts:
        lang === "es"
          ? { voice_id: ELEVEN_VOICE_ID_ES, model_id: ELEVEN_TTS_MODEL_ES, stability: ELEVEN_STABILITY_ES, speed: ELEVEN_SPEED, ...(voices.length ? { supported_voices: voices } : {}) }
          : lang === "ca"
            ? { voice_id: ELEVEN_VOICE_ID_ES, model_id: ELEVEN_TTS_MODEL_CA, stability: ELEVEN_STABILITY_ES, speed: ELEVEN_SPEED, ...(voices.length ? { supported_voices: voices } : {}) }
            : { voice_id: ELEVEN_VOICE_ID, model_id: ELEVEN_TTS_MODEL, speed: ELEVEN_SPEED, ...(voices.length ? { supported_voices: voices } : {}) },
      conversation: { max_duration_seconds: ELEVEN_MAX_CALL_S },
      // woken this long into his silence; the one check-in is the page's, a repeat it skips (skip_turn) or the page hushes
      turn: { turn_timeout: ELEVEN_TURN_TIMEOUT_S, turn_eagerness: ELEVEN_TURN_EAGERNESS },
    },
    // tts.voice_id: each call speaks in the voice of who answers it, set by the page at the call's start
    platform_settings: { overrides: { conversation_config_override: { agent: { prompt: { prompt: true }, first_message: true, language: true }, tts: { voice_id: true } } } },
  };
}

/** the same, its tools left as they are (a PATCH with tools would make a new copy of each tool on the account). */
export function withoutTools(body: ReturnType<typeof agentBody>) {
  const { tools: _t, ...prompt } = body.conversation_config.agent.prompt;
  return { ...body, conversation_config: { ...body.conversation_config, agent: { ...body.conversation_config.agent, prompt } } };
}

/** the tool names an agent on the account has (its inline tools, as the GET returns them). */
export function toolNames(agent: any): string[] {
  const p = agent?.conversation_config?.agent?.prompt ?? {};
  return [...(Array.isArray(p.tools) ? p.tools : []).map((t: any) => String(t?.name ?? "")), ...(Array.isArray(p.built_in_tools) ? [] : Object.keys(p.built_in_tools ?? {}).filter((k) => p.built_in_tools[k]))].filter(Boolean);
}

/** the first link after a start waits this long for the agent's update (its voices and the per-call voice allowed). */
export const PATCH_WAIT_MS = 5_000;
/** how long a link made when the call page opened waits for its press (ElevenLabs lets a signed link start a
 * conversation within 15 minutes; 10 keeps a margin). */
export const READY_LINK_MS = 10 * 60_000;

export interface ElevenLink {
  agentId: string;
  signedUrl: string;
}

/**
 * The console's door to ElevenLabs Agents: `link()` finds (or makes, once) the desk agent and returns a signed link
 * for one call. `key` reads agent-team-console/ELEVENLABS_API_KEY per call, held in memory only.
 */
type ElevenOpts = { /** a preset that keeps no knowledge base (his two agents: every call's context is injected at its start): any document on the account is taken off once per console start. */ noKnowledge?: boolean; /** the agent's name on the account (default: the Team desk's); the objectives coach has its own. */ name?: string; tags?: string[]; key: () => Promise<string | undefined>; prompt: () => string; firstMessage: () => string; tools: () => ToolDef[]; f?: typeof fetch; known?: { get(): string | undefined; set(id: string): void }; /** the agent as made on the account (default agentBody); the public clinic receptionist (clinicDemo.ts) takes no overrides. */ body?: typeof agentBody; /** the voices a call may switch to on the same line (the managers', in the agent's language). */ voices?: (lang?: CallLang) => SwitchVoice[] };

/** one door per language: English is the agent as before, Spanish and Catalan each its own agent, found again by its
 * name. `known` (the agent id kept in the console) belongs to the door's own language: `knownLang` (default English). */
export function elevenCalls(o0: ElevenOpts & { knownLang?: CallLang }) {
  // only his two call agents are shared by several doors; a product line (a clinic) keeps its door's own tools
  const name = o0.name ?? ELEVEN_AGENT_NAME;
  const o = name === ELEVEN_AGENT_NAME || name === OBJECTIVE_AGENT_NAME ? { ...o0, tools: shareTools(name, o0.tools), noKnowledge: true } : o0;
  const own = o.knownLang ?? "en";
  const lines = new Map<CallLang, ReturnType<typeof elevenLine>>();
  const of = (lang: CallLang = "en") => {
    let l = lines.get(lang);
    if (!l) lines.set(lang, (l = elevenLine(lang === own ? o : { ...o, known: undefined }, lang)));
    return l;
  };
  return {
    /** a link for one call in this language (English by default). */
    link: (lang?: CallLang) => of(lang).link(),
    /** the call page opened: make the next call's link in this language now. */
    warm: (lang?: CallLang) => of(lang).warm(),
    isWarm: (lang?: CallLang) => of(lang).isWarm(),
    /** the agent's instructions as ElevenLabs holds them now: the copy a call really uses, read back. */
    live: (lang?: CallLang) => of(lang).live(),
  };
}

function elevenLine(o: ElevenOpts, lang: CallLang) {
  const f = o.f ?? fetch;
  const agentName = langAgentName(o.name ?? ELEVEN_AGENT_NAME, lang);
  let agentId: string | undefined;
  const api = async (k: string, method: string, path: string, body?: unknown) => {
    let r: Response;
    try {
      r = await f(`https://api.elevenlabs.io${path}`, { method, headers: { "xi-api-key": k, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15_000) });
    } catch (e) {
      throw new VoiceError(502, "elevenlabs_down", `ElevenLabs did not answer (${(e as Error).message.slice(0, 120)})`);
    }
    const j = (await r.json().catch(() => ({}))) as any;
    if (!r.ok) throw new VoiceError(502, "elevenlabs_refused", `ElevenLabs refused the call (${r.status}): ${String(j?.detail?.message ?? j?.detail?.status ?? JSON.stringify(j?.detail ?? "no message")).slice(0, 200)}`);
    return j;
  };
  let patched: Promise<unknown> | undefined;
  async function agent(k: string): Promise<string> {
    if (agentId) return agentId;
    let id: string | undefined = o.known?.get() || undefined;
    if (!id) {
      const found = await api(k, "GET", `/v1/convai/agents?search=${encodeURIComponent(agentName)}&page_size=30`);
      id = (found.agents ?? []).find((a: any) => a.name === agentName)?.agent_id;
    }
    const body = (o.body ?? agentBody)(o.prompt(), o.firstMessage(), o.tools(), agentName, o.tags, lang, o.voices?.(lang) ?? []);
    // found: brought in step with this console's greeting once per start, in the background (the call
    // never waits on it; each call overrides the prompt and greeting anyway); gone from the account: the signed link's
    // 404 makes it again (link()).
    if (id) {
      const known = id;
      // a tool added on the console (the briefer's lookups) reaches an agent made before it: when the agent
      // lacks one of the console's tool names, the PATCH carries the tools once; else it leaves them as they are.
      // The first link waits for it (at most PATCH_WAIT_MS): a call that sets its voice before the agent allows it is
      // refused by ElevenLabs ("Override for field 'voice_id' is not allowed by config") and drops after a second.
      patched = api(k, "GET", `/v1/convai/agents/${encodeURIComponent(known)}`)
        .catch(() => undefined)
        .then((have) => {
          // an agent that could not be read keeps its tools (never a copy of every tool on a failed read); a tool that
          // moved from the page to the server or to a new address counts as changed
          const missing = !!have && toolsDiffer(have, body.conversation_config.agent.prompt.tools as any[]);
          return api(k, "PATCH", `/v1/convai/agents/${encodeURIComponent(known)}`, missing ? body : withoutTools(body));
        })
        .catch((e) => {
          if (!/\(404\)/.test((e as Error).message)) console.warn(`voice: ElevenLabs agent not updated: ${(e as Error).message}`);
        });
    }
    id ??= (await api(k, "POST", "/v1/convai/agents/create", body)).agent_id as string | undefined;
    if (!id) throw new VoiceError(502, "elevenlabs_refused", "ElevenLabs made no agent");
    agentId = id;
    o.known?.set(id);
    if (o.noKnowledge) void knowledgeOffOnce(k, id);
    return id;
  }
  // no knowledge base on his two presets (the owner, 29 Nov: "everything else we kind of dynamically inject"):
  // the objectives list once kept there let an objective's call read every other objective; each call now
  // carries its own context in its instructions. Once per console start (and per agent): any document taken off and deleted.
  async function knowledgeOffOnce(k: string, id: string) {
    if (knowledgeSent.has(id)) return;
    knowledgeSent.add(id);
    try {
      if (patched) await patched;
      const have = await api(k, "GET", `/v1/convai/agents/${encodeURIComponent(id)}`);
      const docs = (have?.conversation_config?.agent?.prompt?.knowledge_base ?? []) as { id?: string }[];
      if (!docs.length) return;
      await api(k, "PATCH", `/v1/convai/agents/${encodeURIComponent(id)}`, { conversation_config: { agent: { prompt: { knowledge_base: [], rag: { enabled: false } } } } });
      for (const d of docs) if (d?.id) await api(k, "DELETE", `/v1/convai/knowledge-base/${encodeURIComponent(d.id)}?force=true`).catch(() => undefined);
    } catch (e) {
      knowledgeSent.delete(id);
      console.warn(`voice: ElevenLabs knowledge not taken off: ${(e as Error).message}`);
    }
  }
  // a call took 30 s or more to connect (the owner, said again: "find whether it is ElevenLabs or our side ... fix it"): a link
  // asked for when the call page opens (`warm`), kept here for one call: the next press takes it instead of waiting on
  // the key and ElevenLabs. Only the signed link is kept (one conversation, ElevenLabs lets it start within 15 minutes),
  // never the key: the key is fetched for that one ask and dropped, as on every call.
  let ready: { link: ElevenLink; at: number } | undefined;
  let warming: Promise<void> | undefined;
  const fresh = () => !!ready && Date.now() - ready.at < READY_LINK_MS;
  async function fetchLink(): Promise<ElevenLink> {
    const k = await o.key();
    if (!k) throw new VoiceError(503, "no_key", "the console has no ELEVENLABS_API_KEY (secret store agent-team-console/ELEVENLABS_API_KEY)");
    const id = await agent(k);
    if (patched) {
      const p = patched;
      await Promise.race([p, new Promise((ok) => setTimeout(ok, PATCH_WAIT_MS).unref?.())]);
      patched = undefined;
    }
    try {
      const j = await api(k, "GET", `/v1/convai/conversation/get-signed-url?agent_id=${encodeURIComponent(id)}`);
      return { agentId: id, signedUrl: j.signed_url };
    } catch (e) {
      // the agent was deleted on the account: make it again once.
      if (!/\(404\)/.test((e as Error).message)) throw e;
      agentId = undefined;
      o.known?.set("");
      const again = await agent(k);
      const j = await api(k, "GET", `/v1/convai/conversation/get-signed-url?agent_id=${encodeURIComponent(again)}`);
      return { agentId: again, signedUrl: j.signed_url };
    }
  }
  return {
    /** a link for one call: the one made when the page opened when it is still fresh (taken once), else a new one. */
    async link(): Promise<ElevenLink & { warm?: boolean }> {
      // a press while the page's link is still coming waits for that one (never a second key fetch beside it)
      if (warming) await warming;
      if (fresh()) {
        const l = ready!.link;
        ready = undefined;
        return { ...l, warm: true };
      }
      ready = undefined;
      return fetchLink();
    },
    /** the call page opened: make the next call's link now (one at a time; a fresh one is kept, never a second). */
    warm(): Promise<void> {
      if (fresh()) return Promise.resolve();
      warming ??= fetchLink()
        .then((link) => void (ready = { link, at: Date.now() }))
        .catch(() => undefined)
        .finally(() => (warming = undefined));
      return warming;
    },
    /** a link is waiting for the next call (tests, the state route). */
    isWarm: () => fresh(),
    /** her instructions as the account holds them (after any update in flight): what a call is really given. */
    async live(): Promise<{ agentId: string; prompt: string }> {
      const k = await o.key();
      if (!k) throw new VoiceError(503, "no_key", "no ELEVENLABS_API_KEY");
      const id = await agent(k);
      if (patched) await patched;
      const have = await api(k, "GET", `/v1/convai/agents/${encodeURIComponent(id)}`);
      return { agentId: id, prompt: String(have?.conversation_config?.agent?.prompt?.prompt ?? "") };
    },
  };
}
/** the door a voice uses; tests fake `link` alone (warm is the page-open link). */
const knowledgeSent = new Set<string>();
export type ElevenCalls = { link(lang?: CallLang): Promise<ElevenLink & { warm?: boolean }>; warm?(lang?: CallLang): Promise<void>; isWarm?(lang?: CallLang): boolean; live?(lang?: CallLang): Promise<{ agentId: string; prompt: string }> };

/**
 * A call's transcript as ElevenLabs kept it (the owner on call_33379122: "I want that answer to become yes": every
 * word of every call reaches the desk). A call whose page died (a drop, a locked phone, a closed tab) never sent its
 * lines; ElevenLabs keeps the conversation on its side, so the console reads it back: the agent's conversations that started
 * within a minute of the call's start, the nearest one, then its transcript. Lines as the page sends them (`owner` /
 * `voice` / `tool`); undefined when none is found or ElevenLabs does not answer (the caller tries again later).
 */
/**
 * the ElevenLabs conversation of a call: the agent's conversation that started nearest the call's start (within 90 s),
 * undefined when none. Shared by the transcript read-back and the call's recording (callAudio.ts).
 */
export async function elevenConversationId(k: string, agentId: string, startedAt: string, f: typeof fetch = fetch): Promise<string | undefined> {
  const t = Math.floor(Date.parse(startedAt) / 1000);
  if (!Number.isFinite(t) || !agentId) return undefined;
  const r = await f(`https://api.elevenlabs.io/v1/convai/conversations?agent_id=${encodeURIComponent(agentId)}&call_start_after_unix=${t - 120}&call_start_before_unix=${t + 120}&page_size=20`, { headers: { "xi-api-key": k }, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new VoiceError(502, "elevenlabs_refused", `ElevenLabs refused the conversation list (${r.status})`);
  const list = (await r.json()) as any;
  const near = ((list?.conversations ?? []) as any[])
    .filter((c) => c?.conversation_id && Math.abs(Number(c.start_time_unix_secs) - t) <= 90)
    .sort((a, b) => Math.abs(Number(a.start_time_unix_secs) - t) - Math.abs(Number(b.start_time_unix_secs) - t))[0];
  return near ? String(near.conversation_id) : undefined;
}

/** the expressive voice's stage directions ("[thoughtful]", "[amable]"): acted, never said, so never in a transcript. */
export const withoutAudioTags = (t: string) => t.replace(/\[[\p{Ll} ]{2,30}\]/gu, "").replace(/\s{2,}/g, " ").trim();

/** a tool answer that says it did not work (the console's own wording: Not possible as said, Not written, Not done, failed). */
export const TOOL_FAILED = /^(Not possible|Not written|Not done|Not switched|Not passed|The lookup failed|This line cannot|No answer)/i;

export async function elevenTranscript(k: string, agentId: string, startedAt: string, f: typeof fetch = fetch): Promise<{ conversationId: string; lines: { who: string; text: string }[] } | undefined> {
  const get = async (p: string) => {
    const r = await f(`https://api.elevenlabs.io${p}`, { headers: { "xi-api-key": k }, signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new VoiceError(502, "elevenlabs_refused", `ElevenLabs refused the transcript read (${r.status})`);
    return (await r.json()) as any;
  };
  const id = await elevenConversationId(k, agentId, startedAt, f);
  if (!id) return undefined;
  const near = { conversation_id: id };
  const conv = await get(`/v1/convai/conversations/${encodeURIComponent(near.conversation_id)}`);
  const lines: { who: string; text: string }[] = [];
  for (const m of (conv?.transcript ?? []) as any[]) {
    const text = typeof m?.message === "string" ? (m.role === "user" ? m.message.trim() : withoutAudioTags(m.message)) : "";
    if (text) lines.push({ who: m.role === "user" ? "owner" : "voice", text });
    for (const tc of (Array.isArray(m?.tool_calls) ? m.tool_calls : []) as any[]) if (tc?.tool_name) lines.push({ who: "tool", text: `called ${String(tc.tool_name)}` });
    // a tool that failed keeps its answer on the transcript, so a failure is counted and fixed, never lost
    for (const tr of (Array.isArray(m?.tool_results) ? m.tool_results : []) as any[]) {
      const v = String(tr?.result_value ?? "");
      if (tr?.tool_name && (tr.is_error || TOOL_FAILED.test(v))) lines.push({ who: "tool", text: `${String(tr.tool_name)} failed: ${v.replace(/\s+/g, " ").trim().slice(0, 240)}` });
    }
  }
  return { conversationId: String(near.conversation_id), lines };
}
