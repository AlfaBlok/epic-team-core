import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb, type DB } from "../src/db.js";
import { createVoice, wholeCallText, type DeskPort } from "../src/voice/voice.js";
import { mountVoice } from "../src/voice/routes.js";
import { callAudioFile, createCallAudio, keepCallAudio } from "../src/voice/callAudio.js";
import type { DeskView } from "../src/desk/session.js";
vi.hoisted(async () => (await import("../src/identity.js")).setIdentity({ owner: "Sam" }));

// 28 Nov, the owner on call_d70ea6cf (28 Nov): "estas llamadas están siendo grabadas ... no solo
// transcritas, sino literalmente la voz". Every call's recording, both voices, is kept beside its transcript.

let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "console-callaudio-"));
  const db: DB = openDb(path.join(dir, "console.db"));
  const audio = path.join(dir, "call-audio");
  cleanup = () => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  const clock = { t: Date.parse("2026-11-28T17:00:00Z") };
  const desk: DeskPort = { send: vi.fn(async () => ({ threadId: "th", pending: false })), view: async () => ({ available: true, sending: 0, hasEarlier: false, messages: [], working: false }) as unknown as DeskView };
  const mint = vi.fn(async () => ({ value: "ek", expires_at: Math.floor(clock.t / 1000) + 60, session: { id: "sess" } }));
  const voice = createVoice({ db, mint, desk, quickStatus: async () => ({ text: "", waiting: 0, stuck: 0, working: 0 }), now: () => clock.t });
  const call = (id: string, o: { reason: string; endedAt?: string; session?: string }) =>
    db
      .prepare("INSERT INTO voice_calls (id, started_at, last_beat_at, ended_at, end_reason, model, session_id, tenant_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, "2026-11-28T16:34:40.000Z", "2026-11-28T16:54:00.000Z", o.endedAt ?? "2026-11-28T16:54:32.000Z", o.reason, "elevenlabs-agents", o.session ?? "agent_es", "home");
  const t0 = Math.floor(Date.parse("2026-11-28T16:34:40.000Z") / 1000);
  const ready = new Set<string>(["conv_leo"]);
  const f = vi.fn(async (u: string | URL | Request) => {
    const url = String(u);
    if (url.includes("/v1/convai/conversations?")) return new Response(JSON.stringify({ conversations: [{ conversation_id: "conv_leo", start_time_unix_secs: t0 + 1 }, { conversation_id: "conv_far", start_time_unix_secs: t0 + 600 }] }), { status: 200 });
    const m = /conversations\/([^/]+)\/audio$/.exec(url);
    if (m) return ready.has(m[1]!) ? new Response(new Uint8Array([0x49, 0x44, 0x33, 1, 2, 3]), { status: 200, headers: { "content-type": "audio/mpeg" } }) : new Response("{}", { status: 404 });
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  return { db, audio, clock, voice, call, f, ready };
}

describe("call recordings ", () => {
  it("keeps the nearest conversation's audio as <call id>.mp3; none when ElevenLabs has no audio yet", async () => {
    const s = setup();
    expect(await keepCallAudio("k", s.audio, { id: "call_d70ea6cf", session_id: "agent_es", started_at: "2026-11-28T16:34:40.000Z" }, s.f)).toBe("kept");
    expect(fs.readFileSync(callAudioFile(s.audio, "call_d70ea6cf")!).length).toBe(6);
    s.ready.clear();
    expect(await keepCallAudio("k", s.audio, { id: "call_57ef3a95", session_id: "agent_es", started_at: "2026-11-28T16:34:40.000Z" }, s.f)).toBe("none");
    expect(callAudioFile(s.audio, "call_57ef3a95")).toBeUndefined();
    // never a path: only a call id names a file
    expect(callAudioFile(s.audio, "../console.db")).toBeUndefined();
  });

  it("the keeper: an ended call a minute later, never a test call, tried again until its audio is there", async () => {
    const s = setup();
    s.call("call_d70ea6cf", { reason: "call_limit" });
    s.call("call_b84f2aa1", { reason: "test_e84s82" });
    s.call("call_00000001", { reason: "hangup", endedAt: "2026-11-28T16:59:30.000Z" }); // ended 30 s ago: not yet
    s.ready.clear();
    const keeper = createCallAudio({ db: s.db, key: async () => "k", dir: s.audio, f: s.f, now: () => s.clock.t });
    expect(await keeper.tick()).toEqual([]);
    s.ready.add("conv_leo");
    expect(await keeper.tick()).toEqual(["call_d70ea6cf"]);
    expect(await keeper.tick()).toEqual([]); // kept once
    expect(callAudioFile(s.audio, "call_b84f2aa1")).toBeUndefined();
    s.clock.t += 60_000;
    expect(await keeper.tick()).toEqual(["call_00000001"]);
  });

  it("the route plays it on the owner's own console only; the whole-call post links it", async () => {
    const s = setup();
    s.call("call_d70ea6cf", { reason: "hangup" });
    await keepCallAudio("k", s.audio, { id: "call_d70ea6cf", session_id: "agent_es", started_at: "2026-11-28T16:34:40.000Z" }, s.f);
    const home = new Hono();
    mountVoice(home, s.voice, { world: () => "home", audioFile: (id) => callAudioFile(s.audio, id) });
    const r = await home.request("/voice/calls/call_d70ea6cf/audio");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("audio/mpeg");
    expect((await r.arrayBuffer()).byteLength).toBe(6);
    expect((await home.request("/voice/calls/call_ffffffff/audio")).status).toBe(404);
    const other = new Hono();
    mountVoice(other, s.voice, { world: () => "social-world", audioFile: (id) => callAudioFile(s.audio, id) });
    expect((await other.request("/voice/calls/call_d70ea6cf/audio")).status).toBe(403);
    const text = wholeCallText(s.db, { id: "call_d70ea6cf", startedAt: "2026-11-28T16:34:40.000Z", seconds: 1191, costUsd: 0, model: "elevenlabs-agents" }, [{ who: "owner", text: "Hola" }]);
    expect(text).toMatch(/Recording, both voices .*\/api\/voice\/calls\/call_d70ea6cf\/audio/);
    expect(wholeCallText(s.db, { id: "call_x", startedAt: "2026-11-28T16:34:40.000Z", seconds: 1, costUsd: 0, model: "gpt-realtime" }, [])).not.toMatch(/Recording/);
  });
});
