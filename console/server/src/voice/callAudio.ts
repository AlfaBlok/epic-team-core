import fs from "node:fs";
import path from "node:path";
import type { DB } from "../db.js";
import { defaultDbPath } from "../db.js";
import { elevenConversationId } from "./elevenAgent.js";

/**
 * Every call's recording, both voices, kept beside its transcript (the owner on call_d70ea6cf, 28 Nov: "estas llamadas
 * están siendo grabadas ... no solo transcritas, sino literalmente la voz"; the social team cuts videos from them).
 *
 *   call ends ──▶ every minute: its ElevenLabs conversation (agent id + start) ──▶ GET …/conversations/<id>/audio
 *            ──▶ <console data>/call-audio/<call id>.mp3 ──▶ GET /api/voice/calls/<call id>/audio (owner's console)
 *
 * ElevenLabs keeps the conversation's audio a little after the call; a read that finds none yet is tried again on the next
 * tick for CALL_AUDIO_RETRY_MS. A test call (`test…` end reason) is never kept. The file's presence is the record: no column.
 */
export const CALL_AUDIO_SINCE = "2026-11-26T00:00:00.000Z";
/** ElevenLabs needs a moment after the end to hold the conversation's audio. */
export const CALL_AUDIO_SETTLE_MS = 60_000;
/** a call whose audio is not there yet is tried again for this long after its end, then left. */
export const CALL_AUDIO_RETRY_MS = 24 * 3_600_000;
/** a call id as the console makes them (never a path). */
export const CALL_ID = /^call_[a-f0-9]{8}$/;

export const callAudioDir = (env: NodeJS.ProcessEnv = process.env) => env.CONSOLE_CALL_AUDIO_DIR ?? path.join(path.dirname(defaultDbPath()), "call-audio");
/** the kept recording of a call, or undefined (none yet, or not a call id). */
export function callAudioFile(dir: string, id: string): string | undefined {
  if (!CALL_ID.test(id)) return undefined;
  const p = path.join(dir, `${id}.mp3`);
  return fs.existsSync(p) && fs.statSync(p).size > 0 ? p : undefined;
}

/** one call's recording from ElevenLabs into `dir`: "kept", "none" (no conversation or no audio yet). */
export async function keepCallAudio(k: string, dir: string, call: { id: string; session_id: string; started_at: string }, f: typeof fetch = fetch): Promise<"kept" | "none"> {
  if (!CALL_ID.test(call.id)) return "none";
  const conv = await elevenConversationId(k, call.session_id, call.started_at, f);
  if (!conv) return "none";
  const r = await f(`https://api.elevenlabs.io/v1/convai/conversations/${encodeURIComponent(conv)}/audio`, { headers: { "xi-api-key": k }, signal: AbortSignal.timeout(120_000) });
  if (r.status === 404) return "none";
  if (!r.ok) throw new Error(`ElevenLabs refused the audio read (${r.status})`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (!buf.length) return "none";
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${call.id}.mp3.part`);
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, path.join(dir, `${call.id}.mp3`));
  return "kept";
}

type Row = { id: string; session_id: string; started_at: string; ended_at: string };

/** the every-minute keeper: each ended, non-test ElevenLabs call without its recording yet, a few per tick. */
export function createCallAudio(o: { db: DB; key: () => Promise<string | undefined>; dir?: string; f?: typeof fetch; now?: () => number; since?: string; perTick?: number }) {
  const dir = o.dir ?? callAudioDir();
  const now = () => o.now?.() ?? Date.now();
  let running = false;
  async function tick(): Promise<string[]> {
    if (running) return [];
    running = true;
    const kept: string[] = [];
    try {
      const rows = o.db
        .prepare(
          `SELECT id, session_id, started_at, ended_at FROM voice_calls
             WHERE ended_at IS NOT NULL AND session_id LIKE 'agent_%' AND COALESCE(end_reason, '') NOT LIKE 'test%'
               AND ended_at >= ? AND ended_at <= ? ORDER BY ended_at DESC LIMIT 200`,
        )
        .all(new Date(Math.max(Date.parse(o.since ?? CALL_AUDIO_SINCE), now() - CALL_AUDIO_RETRY_MS)).toISOString(), new Date(now() - CALL_AUDIO_SETTLE_MS).toISOString()) as Row[];
      const due = rows.filter((r) => !callAudioFile(dir, r.id)).slice(0, o.perTick ?? 3);
      if (!due.length) return kept;
      const k = await o.key();
      if (!k) return kept;
      for (const r of due) {
        try {
          if ((await keepCallAudio(k, dir, r, o.f)) === "kept") {
            kept.push(r.id);
            console.log(`[voice] ${r.id}: recording kept (${dir})`);
          }
        } catch (e) {
          console.warn(`[voice] ${r.id}: recording not kept yet (${(e as Error).message.slice(0, 120)})`);
        }
      }
    } finally {
      running = false;
    }
    return kept;
  }
  return { tick, dir };
}
