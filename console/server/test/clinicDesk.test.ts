import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { DEFAULT_OBJECTIVE, RECORDING_RULES, deskView, mountClinicDesk, rewriteLearnings } from "../src/clinicDesk.js";
import { clinicAgentBody } from "../src/voiceAgentMaker.js";
import type { Clinic } from "../src/clinicDemo.js";

// the owner's note of 4 Dec: one wheel per business, its objective "man the WhatsApp and the telephone", key
// results missed calls (target zero) and a rating over four, a voice agents chapter with her context and her tools.
function home() {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "desk-"));
  fs.mkdirSync(path.join(h, "docs/agents"), { recursive: true });
  fs.mkdirSync(path.join(h, "docs/learnings/agents"), { recursive: true });
  fs.writeFileSync(
    path.join(h, "docs/agents/acme-receptionist.json"),
    JSON.stringify({ agent: "Recepcionista · Acme (acme)", agentId: "agent_1", adopted: "2026-12-03T12:00:00Z", learnings: "acme-receptionist", built: { at: "2026-12-03T23:30:00Z", docs: [{ chapter: "Context", chars: 978 }, { chapter: "Calls", chars: 176 }] }, taken: { at: "2026-12-04T05:29:00Z", calls: 5 } }),
  );
  fs.writeFileSync(path.join(h, "docs/learnings/agents/acme-receptionist.md"), "# Learnings\n- Fridays close at two.\n- Sam does the project meetings.\n");
  fs.writeFileSync(path.join(h, "docs/agents/other-receptionist.json"), JSON.stringify({ agent: "Other" }));
  fs.writeFileSync(
    path.join(h, "docs/agents/tool-check.json"),
    JSON.stringify({ at: "2026-12-04T05:39:00Z", agents: [{ agent: "Recepcionista · Acme (acme)", agentId: "agent_1", tools: { free_slots: true, send_invite: false } }, { agent: "Team desk manager", tools: { read_card: true } }] }),
  );
  return h;
}
const acme = { slug: "acme", clinic: "Acme", city: "Barcelona", receptionist: "Clara", workspace: "ws-1", objectives: [{ goal: "Book every new client", target: "10 a week" }] } as unknown as Clinic;

describe("EpicDesk's own screen", () => {
  it("draws each business as a wheel: its objective, its key results and its voice agents", () => {
    const v = deskView("ws-1", [acme], home(), new Map([["acme", { calls: 4, answered: 4 } as never]]));
    expect(v.business).toBe("Acme");
    const w = v.wheels[0]!;
    expect(w.objective).toEqual(DEFAULT_OBJECTIVE);
    expect(w.keyResults.map((k) => [k.id, k.target, k.current, k.light])).toEqual([
      ["missed-calls", "0", "0", "green"],
      ["rating", "over 4", null, "none"],
      ["said-1", "10 a week", null, "none"],
    ]);
    expect(w.keyResults.every((k) => k.objective === DEFAULT_OBJECTIVE.id)).toBe(true);
    // only this business's agents, then the desk manager
    expect(w.agents.map((a) => a.role)).toEqual(["Front desk", "Desk manager"]);
    const clara = w.agents[0]!;
    expect(clara.name).toBe("Recepcionista · Acme");
    expect(clara.tools).toEqual([{ name: "free_slots", ok: true }, { name: "send_invite", ok: false }]);
    const t = clara.timeline.map((x) => x.what);
    expect(t[0]).toBe("Made from the business file: her voice, her rules and her tools.");
    expect(t[1]).toBe("Knowledge built from Context (978 characters) and Calls (176 characters).");
    expect(t).toContain("2 learnings you approved, in her instructions.");
    expect(t).toContain("5 calls brought back into the Calls chapter.");
    expect(t.at(-1)).toBe("Each call: nothing new is added. Her tools read your calendar and inbox live.");
    expect(clara.timeline.at(-1)!.at).toBeNull();
    expect(w.agents[1]!.tools).toEqual([{ name: "read_card", ok: true }]);
  });

  it("a missed call turns the first key result red; no week is no number", () => {
    expect(deskView("ws-1", [acme], home(), new Map([["acme", { calls: 3, answered: 2 } as never]])).wheels[0]!.keyResults[0]).toMatchObject({ current: "1", light: "red" });
    expect(deskView("ws-1", [acme], home(), new Map()).wheels[0]!.keyResults[0]).toMatchObject({ current: null, light: "none" });
  });

  it("serves the workspace's wheels, one per clinic file naming it, and null for a workspace with none", async () => {
    const h = home();
    const api = new Hono();
    const b = { ...acme, slug: "other", clinic: "Other" } as Clinic;
    mountClinicDesk(api, { clinics: () => new Map([["acme", acme], ["other", b]]), home: () => h, week: async () => ({ calls: 0, answered: 0 }) as never });
    const r = await api.request("/tenants/ws-1/desk");
    const j = (await r.json()) as { wheels: { name: string }[]; recording: typeof RECORDING_RULES };
    expect(j.wheels.map((w) => w.name)).toEqual(["Acme", "Other"]);
    expect(j.recording.rules.length).toBeGreaterThan(3);
    expect(await (await api.request("/tenants/ws-2/desk")).json()).toBeNull();
  });

  it("the practice picks her voice and pace: two fields of its file, one commit, and her agent's body carries the pace", async () => {
    const h = home();
    fs.mkdirSync(path.join(h, "docs/clinics"), { recursive: true });
    fs.writeFileSync(path.join(h, "docs/clinics/acme.json"), JSON.stringify({ slug: "acme", clinic: "Acme" }));
    const wrote: string[] = [];
    const api = new Hono();
    mountClinicDesk(api, {
      clinics: () => new Map([["acme", acme]]),
      home: () => h,
      week: async () => undefined,
      write: async (dir, rel, make, msg) => {
        const f = path.join(dir, rel);
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, make(fs.existsSync(f) ? fs.readFileSync(f, "utf8") : undefined));
        wrote.push(msg);
        return { state: "pushed" };
      },
      now: () => Date.parse("2026-12-04T12:00:00Z"),
    });
    const post = (b: unknown) => api.request("/tenants/ws-1/desk/acme/voice", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
    expect((await post({ voiceId: "nope" })).status).toBe(400);
    expect((await post({ speed: 2 })).status).toBe(400);
    expect((await post({ voiceId: "EXAVITQu4vr4xnSDxMaL", speed: 1.1 })).status).toBe(200);
    expect(JSON.parse(fs.readFileSync(path.join(h, "docs/clinics/acme.json"), "utf8"))).toMatchObject({ clinic: "Acme", voiceId: "EXAVITQu4vr4xnSDxMaL", speed: 1.1 });
    expect(wrote[0]).toBe("EpicDesk: Acme picked the voice Sarah and a faster pace for Clara");
    const b = clinicAgentBody({ voiceId: "v", lang: "en", speed: 1.1 })("p", "hi", [] as never);
    expect((b.conversation_config.tts as { speed?: number }).speed).toBe(1.1);
    expect((clinicAgentBody({ voiceId: "v", lang: "en" })("p", "hi", [] as never).conversation_config.tts as { speed?: number }).speed).toBeUndefined();
    // her learnings: the whole list back, kept lines keep their date and source
    const put = (lines: unknown) => api.request("/tenants/ws-1/desk/acme/learnings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ lines }) });
    const r = (await (await put(["Fridays close at two.", "Parking is on Aribau street."])).json()) as { learnings: { text: string; at: string; from: string }[] };
    expect(r.learnings).toEqual([
      { text: "Fridays close at two.", at: "2026-12-04", from: "the practice, on EpicDesk" },
      { text: "Parking is on Aribau street.", at: "2026-12-04", from: "the practice, on EpicDesk" },
    ]);
    expect((await put("x")).status).toBe(400);
    expect((await api.request("/tenants/ws-2/desk/acme/learnings", { method: "PUT", body: "{}" })).status).toBe(404);
  });

  it("rewriting the chapter keeps an unchanged line whole, with what sits under it", () => {
    const cur = "# Learnings: Clara\n\nhead\n\n## Learnings\n\n- 2026-12-01 · Fridays close at two. · from call c1\n  - check: passing since 2026-12-02\n- 2026-12-02 · Old line · from call c2\n";
    const out = rewriteLearnings(cur, ["Fridays close at two.", "New · line"], "", "2026-12-04");
    expect(out).toBe("# Learnings: Clara\n\nhead\n\n## Learnings\n\n- 2026-12-01 · Fridays close at two. · from call c1\n  - check: passing since 2026-12-02\n- 2026-12-04 · New - line · from the practice, on EpicDesk\n");
  });
});
