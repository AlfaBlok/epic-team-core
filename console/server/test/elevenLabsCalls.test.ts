import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { openDb } from "../src/db.js";
import { agentBody, ELEVEN_AGENT_NAME, ELEVEN_MODEL_LABEL, elevenCalls, withoutTools } from "../src/voice/elevenAgent.js";
import { createVoice, VOICE_TOOLS } from "../src/voice/voice.js";

/**
 * The owner asked for voice calls back on through ElevenLabs: with the ElevenLabs door, a call starts on ElevenLabs
 * Agents (a signed link, the console's instructions and greeting, no OpenAI key minted), on its own switch that the
 * 22 Nov switch-off of OpenAI's paid calls does not hold; the agent is found by name, made once, and kept in step.
 */

function fakeEleven(agents: { agent_id: string; name: string }[] = []) {
  const calls: { method: string; url: string; body?: any }[] = [];
  const f = vi.fn(async (url: string, init: RequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method: init.method ?? "GET", url, body });
    const u = new URL(url);
    const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200 });
    if (u.pathname === "/v1/convai/agents") return ok({ agents });
    if (u.pathname === "/v1/convai/agents/create") return ok({ agent_id: "agent_new" });
    if (init.method === "PATCH") return ok({});
    if (u.pathname === "/v1/convai/conversation/get-signed-url") return ok({ signed_url: `wss://el/conv?agent_id=${u.searchParams.get("agent_id")}&sig=1` });
    return new Response("{}", { status: 404 });
  });
  return { f: f as unknown as typeof fetch, calls };
}

describe("calls through ElevenLabs Agents", () => {
  it("the agent: every desk tool as a client tool, end_call for hang_up, prompt and first line overridable per call", () => {
    const b = agentBody("prompt", "Hi", VOICE_TOOLS as any);
    const names = b.conversation_config.agent.prompt.tools.map((t: any) => t.name);
    expect(names).toContain("quick_status");
    expect(names).toContain("ask_the_desk");
    expect(names).toContain("end_call");
    expect(names).not.toContain("hang_up");
    expect(b.platform_settings.overrides.conversation_config_override.agent).toEqual({ prompt: { prompt: true }, first_message: true, language: true });
    expect((withoutTools(b).conversation_config.agent.prompt as any).tools).toBeUndefined();
  });

  it("made once when the account has none; found by name and updated (tools left alone) when it has", async () => {
    const none = fakeEleven();
    const kept: string[] = [];
    const a = elevenCalls({ key: async () => "k", prompt: () => "p", firstMessage: () => "Hi", tools: () => VOICE_TOOLS as any, f: none.f, known: { get: () => kept.at(-1), set: (id) => void kept.push(id) } });
    expect((await a.link()).signedUrl).toContain("agent_id=agent_new");
    expect(none.calls.filter((c) => c.url.endsWith("/agents/create"))).toHaveLength(1);
    await a.link();
    expect(none.calls.filter((c) => c.url.endsWith("/agents/create"))).toHaveLength(1);
    expect(kept).toEqual(["agent_new"]);

    const some = fakeEleven([{ agent_id: "agent_old", name: ELEVEN_AGENT_NAME }]);
    const b = elevenCalls({ key: async () => "k", prompt: () => "p", firstMessage: () => "Hi", tools: () => VOICE_TOOLS as any, f: some.f });
    expect((await b.link()).agentId).toBe("agent_old");
    const patch = some.calls.find((c) => c.method === "PATCH");
    expect(patch?.body.conversation_config.agent.prompt.tools).toBeUndefined();
    expect(some.calls.some((c) => c.url.endsWith("/agents/create"))).toBe(false);
  });

  it("an agent made before a new console tool gets the tools once; one that has them all keeps them", async () => {
    const run = async (has: string[]) => {
      const calls: { method: string; url: string; body?: any }[] = [];
      const f = (async (url: string, init: RequestInit) => {
        const body = init.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ method: init.method ?? "GET", url, body });
        const u = new URL(url);
        const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200 });
        if (u.pathname === "/v1/convai/agents") return ok({ agents: [{ agent_id: "agent_old", name: ELEVEN_AGENT_NAME }] });
        if (u.pathname === "/v1/convai/agents/agent_old" && init.method === "GET") return ok({ conversation_config: { agent: { prompt: { tools: has.map((name) => ({ name })) } } } });
        if (init.method === "PATCH") return ok({});
        if (u.pathname === "/v1/convai/conversation/get-signed-url") return ok({ signed_url: "wss://el/conv?sig=1" });
        return new Response("{}", { status: 404 });
      }) as unknown as typeof fetch;
      const a = elevenCalls({ key: async () => "k", prompt: () => "p", firstMessage: () => "Hi", tools: () => VOICE_TOOLS as any, f });
      await a.link();
      await new Promise((r) => setTimeout(r, 20));
      return calls.find((c) => c.method === "PATCH")?.body.conversation_config.agent.prompt.tools;
    };
    const all = agentBody("p", "Hi", VOICE_TOOLS as any).conversation_config.agent.prompt.tools.map((t: any) => t.name);
    expect(await run(all)).toBeUndefined();
    const sent = await run(all.slice(0, 1));
    expect(sent.map((t: any) => t.name)).toEqual(all);
  });

  it("a call starts on ElevenLabs with the console's instructions, no OpenAI key, and the 22 Nov switch-off does not hold it", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "e84s53-"));
    const db = openDb(path.join(dir, "console.db"));
    const mint = vi.fn(async () => ({ value: "ek", expires_at: 0 }));
    const el = fakeEleven();
    const eleven = elevenCalls({ key: async () => "k", prompt: () => "p", firstMessage: () => "Hi", tools: () => VOICE_TOOLS as any, f: el.f });
    const v = createVoice({ db, mint, eleven, quickStatus: async () => ({ text: "", waiting: 0, stuck: 0, working: 0 }), callsDefault: "off" });
    db.prepare("INSERT INTO voice_settings (key, value) VALUES ('calls', 'off')").run();
    expect(v.state().provider).toBe("elevenlabs");
    expect(v.state().available).toBe(true);
    const s = await v.start();
    expect(mint).not.toHaveBeenCalled();
    expect(s.provider).toBe("elevenlabs");
    expect(s.signedUrl).toContain("agent_new");
    expect(s.instructions).toContain("voice line");
    expect(s.greeting).toBeTruthy();
    expect(s.call.model).toBe(ELEVEN_MODEL_LABEL);
    await v.end(s.call.id, { reason: "hangup" });
    // his switch for these calls is their own
    v.setCalls(false);
    expect(v.state().callsOff).toBe(true);
    expect((db.prepare("SELECT value FROM voice_settings WHERE key = 'calls:elevenlabs'").get() as any).value).toBe("off");
    // without the door, calls stay OpenAI's and the old switch holds them off
    const old = createVoice({ db, mint, quickStatus: async () => ({ text: "", waiting: 0, stuck: 0, working: 0 }), callsDefault: "off" });
    expect(old.state().provider).toBe("openai");
    expect(old.state().callsOff).toBe(true);
  });
});

// his vn_812a5e3d, vn_c3c3c2e5: his calls run on two agents only, each door's tools on the shared agent,
// the expressive voice's stage directions never in a transcript, and no knowledge base on his presets, each objective call carrying its own chapters.
import { shareTools, withoutAudioTags, ELEVEN_TTS_MODEL, ELEVEN_TTS_MODEL_ES } from "../src/voice/elevenAgent.js";
import { objectiveChapters } from "../src/voice/callChapters.js";
import { OBJECTIVE_AGENT_NAME } from "../src/voice/elevenAgent.js";
describe("two live agents", () => {
  it("doors sharing one agent name carry every door's tools, one copy each", () => {
    const a = shareTools("TEST shared", () => [{ name: "x", description: "x", parameters: {} }, { name: "y", description: "y", parameters: {} }]);
    const b = shareTools("TEST shared", () => [{ name: "y", description: "y2", parameters: {} }, { name: "z", description: "z", parameters: {} }]);
    expect(a().map((t) => t.name)).toEqual(["x", "y", "z"]);
    expect(b().map((t) => t.name)).toEqual(["x", "y", "z"]);
  });
  it("every call voice speaks Eleven v4 Turbo in English and Spanish", () => {
    expect(ELEVEN_TTS_MODEL).toBe("eleven_v4_turbo");
    expect(ELEVEN_TTS_MODEL_ES).toBe("eleven_v4_turbo");
  });
  it("stage directions are acted, never written", () => {
    expect(withoutAudioTags("[thoughtful] Hey there. [helpful] Tell me more.")).toBe("Hey there. Tell me more.");
    expect(withoutAudioTags("[amable] Hola, ¿qué tal?")).toBe("Hola, ¿qué tal?");
    expect(withoutAudioTags("Check [E907-S3] now")).toBe("Check [E907-S3] now");
  });
  it("his two presets keep no knowledge base: an old document is taken off and deleted once", async () => {
    const calls: { method: string; url: string; body?: any }[] = [];
    const f = (async (url: string, init: RequestInit) => {
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method: init.method ?? "GET", url, body });
      const u = new URL(url);
      const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200 });
      if (u.pathname === "/v1/convai/agents") return ok({ agents: [{ agent_id: "agent_obj", name: OBJECTIVE_AGENT_NAME }] });
      if (u.pathname === "/v1/convai/agents/agent_obj" && (init.method ?? "GET") === "GET") return ok({ conversation_config: { agent: { prompt: { tools: [], knowledge_base: [{ id: "doc_all_objectives" }] } } } });
      if (u.pathname === "/v1/convai/conversation/get-signed-url") return ok({ signed_url: "wss://el/conv?sig=1" });
      return ok({});
    }) as unknown as typeof fetch;
    const a = elevenCalls({ name: OBJECTIVE_AGENT_NAME, key: async () => "k", prompt: () => "p", firstMessage: () => "Hi", tools: () => [], f });
    await a.link();
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.some((c) => c.method === "PATCH" && Array.isArray(c.body?.conversation_config?.agent?.prompt?.knowledge_base) && c.body.conversation_config.agent.prompt.knowledge_base.length === 0)).toBe(true);
    expect(calls.some((c) => c.method === "DELETE" && c.url.includes("doc_all_objectives"))).toBe(true);
    expect(calls.some((c) => c.method === "POST" && c.url.includes("knowledge-base"))).toBe(false);
  });
  it("an objective call carries only its own product's chapters", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "chapters-"));
    fs.mkdirSync(path.join(home, "docs", "totems"), { recursive: true });
    fs.writeFileSync(path.join(home, "docs", "totems", "acme.json"), JSON.stringify({ product: "acme", name: "Acme", objectives: ["acme-testers"], wheel: { tabs: [{ label: "Key results", holds: "The key results." }, { label: "Audience", holds: "Who it is for." }] } }));
    fs.writeFileSync(path.join(home, "docs", "totems", "other.json"), JSON.stringify({ product: "other", name: "Other", objectives: ["x"], wheel: { tabs: [{ label: "Pipeline", holds: "Deals." }] } }));
    const t = objectiveChapters(home, "acme-testers", "Acme: Get 5 testers");
    expect(t).toContain("(2, Acme's");
    expect(t).toContain("- Key results (carried): The key results.");
    expect(t).toContain("- Audience: Who it is for.");
    expect(t).not.toContain("Pipeline");
    expect(objectiveChapters(home, "unknown", "Other: Do it")).toContain("Pipeline");
    expect(objectiveChapters(home, "unknown", "Nobody: x")).toBe("");
  });
});
