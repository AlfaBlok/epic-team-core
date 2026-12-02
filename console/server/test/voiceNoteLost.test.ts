import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb, type DB } from "../src/db.js";
import { createVoice, type DeskPort } from "../src/voice/voice.js";
import { createVoiceNotes, LOST_AFTER_MS, lostNotes, lostNoteText, tellLostNotes, voiceSendHealth, type Transcriber } from "../src/voice/notes.js";

// (29 Nov: his 29-minute recording never arrived and nothing told him). A recording started on the console that
// was never Sent and whose parts stopped coming 45 min ago is told to him once, within the hour.

let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});
const T0 = Date.parse("2026-12-02T10:00:00Z");
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "console-e6s304-"));
  const db: DB = openDb(path.join(dir, "console.db"));
  cleanup = () => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  let t = T0;
  const desk: DeskPort = {
    send: vi.fn(async () => ({ threadId: "t", pending: false })),
    view: async () => ({ available: true, sending: 0, hasEarlier: false, messages: [], working: false }) as any,
  };
  const transcribe: Transcriber = async () => ({ text: "words", provider: "openai", model: "m" }) as any;
  const voice = createVoice({ db, mint: async () => ({ value: "ek", expires_at: 0 }), desk, quickStatus: async () => ({ text: "", waiting: 0, stuck: 0, working: 0 }), now: () => t });
  const notes = createVoiceNotes({ db, voice, desk, transcribe, dir: path.join(dir, "notes"), now: () => t });
  return { db, notes, at: (ms: number) => (t = ms) };
}
const audio = () => new Uint8Array(1500).fill(7);
const worldOf = (db: DB, id: string) => (db.prepare("SELECT tenant_id FROM voice_notes WHERE id = ?").get(id) as { tenant_id: string }).tenant_id;

describe("a recording that never reaches us is told to him within the hour", () => {
  it("two parts arrived then nothing: lost 45 min after the last part, told once, with what arrived", async () => {
    const s = setup();
    const id = s.notes.start("voice note from the top bar, on /chat").note.id;
    s.at(T0 + 120_000);
    await s.notes.segment(id, 0, audio(), "audio/mp4", 120);
    s.at(T0 + 240_000);
    await s.notes.segment(id, 1, audio(), "audio/mp4", 120);
    const w = worldOf(s.db, id);
    expect(lostNotes(s.db, w, T0 + 240_000 + LOST_AFTER_MS - 60_000)).toEqual([]);
    const at = T0 + 240_000 + LOST_AFTER_MS;
    const told: string[] = [];
    const tell = vi.fn(async (text: string) => (told.push(text), { ok: true }));
    expect(await tellLostNotes(s.db, w, tell, at, "https://team.example/api/voice/notes/")).toEqual([id]);
    expect(told[0]).toContain("A voice note you started at 10:00 UTC (voice note from the top bar, on /chat) never reached us.");
    expect(told[0]).toContain("4 min of it arrived, nothing since 10:04 UTC.");
    expect(told[0]).toContain(`What arrived: https://team.example/api/voice/notes/${id}/audio`);
    expect(told[0]).not.toMatch(/^TEST/);
    // once a note, within the hour of the last part
    expect(await tellLostNotes(s.db, w, tell, at + 60_000)).toEqual([]);
    expect(tell).toHaveBeenCalledTimes(1);
    expect(at - (T0 + 240_000)).toBeLessThan(3600_000);
    expect(voiceSendHealth(s.db, at, w)).toMatchObject({ state: "alert", lost: [id] });
  });

  it("a note still sending parts, a Sent note and a discarded one are never lost", async () => {
    const s = setup();
    const live = s.notes.start().note.id;
    const sent = s.notes.start().note.id;
    const gone = s.notes.start().note.id;
    await s.notes.segment(sent, 0, audio(), "audio/webm", 30);
    await s.notes.finish(sent, { segments: 1, audioBase: "https://c/api/voice/notes" });
    s.notes.discard(gone);
    // the live one keeps getting a part every 2 min
    for (let k = 0; k < 30; k++) {
      s.at(T0 + (k + 1) * 120_000);
      await s.notes.segment(live, k, audio(), "audio/webm", 120);
    }
    const w = worldOf(s.db, live);
    expect(lostNotes(s.db, w, T0 + 31 * 120_000).map((l) => l.id)).toEqual([]);
  });

  it("nothing arrived: says so, no audio link; a failed send is tried again next pass; another world's note is not his", async () => {
    const s = setup();
    const id = s.notes.start("TEST · drop").note.id;
    const w = worldOf(s.db, id);
    s.db.prepare("UPDATE voice_notes SET tenant_id = 'acme' WHERE id != ?").run(id);
    const at = T0 + LOST_AFTER_MS + 1000;
    const down = vi.fn(async () => ({ ok: false, error: "WhatsApp unreachable" }));
    expect(await tellLostNotes(s.db, w, down, at)).toEqual([]);
    const up = vi.fn(async () => ({ ok: true }));
    expect(await tellLostNotes(s.db, w, up, at + 60_000, "https://c/api/voice/notes")).toEqual([id]);
    const text = (up.mock.calls[0] as any)[0] as string;
    expect(text).toMatch(/^TEST · A voice note you started at 10:00 UTC \(drop\) never reached us\. None of it arrived\./);
    expect(text).not.toContain("What arrived");
    expect(lostNotes(s.db, "acme", at)).toEqual([]);
  });

  it("a note older than a day is history, never told", () => {
    const s = setup();
    const id = s.notes.start().note.id;
    expect(lostNotes(s.db, worldOf(s.db, id), T0 + 25 * 3600_000)).toEqual([]);
    expect(lostNoteText({ id, startedAt: "2026-12-02T10:00:00.000Z", lastAt: "2026-12-02T10:00:00.000Z", parts: 0, seconds: 0, test: false })).toContain("please say it again");
  });
});
