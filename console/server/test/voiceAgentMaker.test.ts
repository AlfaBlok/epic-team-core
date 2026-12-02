import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import type { Clinic } from "../src/clinicDemo.js";
import { CLINIC_PRIVACY, clinicAgentSpec, makeVoiceAgent, specBody, specHash } from "../src/voiceAgentMaker.js";

// The one maker: a workspace's chapters in, one agent on the account out, the same agent however often it is made.
const clinic: Clinic = {
  slug: "north",
  clinic: "North Dental",
  city: "Springfield",
  madeUp: true,
  receptionist: "Sam",
  lang: "en",
  hours: { lunes: ["09:00-17:00"] },
  services: [{ name: "Check-up", price: "50 euros", minutes: 30 }],
  notes: ["Parking behind the building."],
  training: [{ lesson: "Say the parking is free after five.", from: "staff meeting", at: "2026-11-30" }],
  objectives: [{ goal: "Book every new patient", measure: "new patients a week" }],
};

function account() {
  const agents = new Map<string, any>();
  const calls: string[] = [];
  let n = 0;
  const f = (async (url: string, init: any = {}) => {
    const u = new URL(url);
    const method = init.method ?? "GET";
    calls.push(`${method} ${u.pathname}`);
    const json = (j: unknown, status = 200) => new Response(JSON.stringify(j), { status });
    if (method === "GET" && u.pathname === "/v1/convai/agents") return json({ agents: [...agents.entries()].map(([agent_id, a]) => ({ agent_id, name: a.name })) });
    if (method === "POST" && u.pathname === "/v1/convai/agents/create") {
      const id = `agent-${++n}`;
      agents.set(id, JSON.parse(init.body));
      return json({ agent_id: id });
    }
    const one = u.pathname.match(/^\/v1\/convai\/agents\/([^/]+)$/);
    if (one && method === "GET") return agents.has(one[1]) ? json(agents.get(one[1])) : json({}, 404);
    if (one && method === "PATCH") return agents.set(one[1], { ...agents.get(one[1]), ...JSON.parse(init.body) }), json({});
    if (u.pathname === "/v1/convai/conversation/get-signed-url") return json({ signed_url: `wss://signed/${u.searchParams.get("agent_id")}` });
    return json({}, 404);
  }) as unknown as typeof fetch;
  return { agents, calls, f };
}
const db = () => {
  const d = new Database(":memory:");
  d.exec("CREATE TABLE voice_settings (key TEXT PRIMARY KEY, value TEXT)");
  return d;
};

describe("the one voice agent maker", () => {
  it("reads the agent from the workspace's chapters: context, training, remit and the legal settings", () => {
    const s = clinicAgentSpec(clinic);
    expect(s.role).toBe("reception");
    expect(s.prompt()).toContain("Parking behind the building.");
    expect(s.prompt()).toContain("Say the parking is free after five.");
    expect(s.prompt()).toContain("Book every new patient");
    expect(s.prompt()).toMatch(/never ask about symptoms/);
    const b = specBody(s) as any;
    expect(b.platform_settings.privacy).toEqual(CLINIC_PRIVACY);
    expect(b.platform_settings.overrides.conversation_config_override.agent.prompt.prompt).toBe(false);
    expect(clinicAgentSpec(clinic, "setup").keptAs).toBe("eleven_clinic_setup_north_agent_id");
  });

  it("a changed chapter changes the spec, an unchanged one never does", () => {
    expect(specHash(clinicAgentSpec(clinic))).toBe(specHash(clinicAgentSpec({ ...clinic })));
    expect(specHash(clinicAgentSpec({ ...clinic, training: [...clinic.training!, { lesson: "Closed on 24 Dec.", from: "owner" }] }))).not.toBe(specHash(clinicAgentSpec(clinic)));
  });

  it("is idempotent: made twice, one agent on the account, kept by its id, brought in step with the same body", async () => {
    const acc = account();
    const d = db();
    const first = await makeVoiceAgent(clinicAgentSpec(clinic), { db: d, key: async () => "k", f: acc.f }).link("en");
    expect(acc.agents.size).toBe(1);
    expect((d.prepare("SELECT value FROM voice_settings WHERE key = 'eleven_clinic_north_agent_id'").get() as any).value).toBe(first.agentId);
    const again = await makeVoiceAgent(clinicAgentSpec(clinic), { db: d, key: async () => "k", f: acc.f }).link("en");
    expect(again.agentId).toBe(first.agentId);
    expect(acc.agents.size).toBe(1);
    expect(acc.calls.filter((c) => c === "POST /v1/convai/agents/create")).toHaveLength(1);
    // a fresh console with no kept id finds it again by its name
    const fresh = await makeVoiceAgent(clinicAgentSpec(clinic), { db: db(), key: async () => "k", f: acc.f }).link("en");
    expect(fresh.agentId).toBe(first.agentId);
    expect(acc.agents.size).toBe(1);
    expect(acc.agents.get(first.agentId).platform_settings.privacy).toEqual(CLINIC_PRIVACY);
  });
});
