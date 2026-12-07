/**
 * Calls missed in the last week, phone side: a phone call to a clinic that never reaches the receptionist leaves no
 * record in the clinic store (a record opens at her first step), so a count read from the store alone cannot see it.
 * This reads ElevenLabs' own call list for each clinic's receptionist agent (the server's own key, never handed out)
 * and counts, per clinic, the inbound phone conversations of the last days in which she never said a word.
 * Only counts leave the server: no number, no word said, no conversation id.
 */
import type { DB } from "./db.js";

const API = "https://api.elevenlabs.io/v1/convai/conversations";
/** the receptionist agents: `eleven_clinic_<slug>_agent_id`; the boss, setup, sales and intake agents are not hers. */
const OTHER_AGENT = /^(boss|setup|sales|intake)_/;

/** `listed` conversations in the window, `read` records opened, `sources` how each record read was started
 * (ElevenLabs' own source names), `numbers` phone numbers ElevenLabs holds per clinic's receptionist. Counts only. */
export type PhoneMissed = { days: number; agents: number; clinics: Record<string, number>; errors: number; listed: number; read: number; sources: Record<string, number>; numbers: Record<string, number>; numbersAll: number };
type Fetcher = (url: string, init: RequestInit) => Promise<{ ok: boolean; status?: number; json(): Promise<any> }>;

/** each clinic's receptionist agent id, from the store's voice settings (our `test-…` clinics left out). */
export function receptionAgents(db: DB): { slug: string; agent: string }[] {
  const rows = db.prepare("SELECT key, value FROM voice_settings WHERE key LIKE 'eleven\\_clinic\\_%\\_agent\\_id' ESCAPE '\\'").all() as { key: string; value: string }[];
  return rows
    .map((r) => ({ slug: r.key.slice("eleven_clinic_".length, -"_agent_id".length), agent: String(r.value || "").trim() }))
    .filter((r) => r.agent && r.slug && !OTHER_AGENT.test(r.slug) && !r.slug.startsWith("test-"));
}

/** did the agent say anything? a conversation whose transcript holds no agent line never reached her. */
export function agentSpoke(conv: any): boolean {
  return ((conv?.transcript ?? []) as any[]).some((m) => m?.role === "agent" && typeof m?.message === "string" && m.message.trim());
}

const PHONE_SOURCE = /twilio|sip|phone|telephon/i;

/** an inbound phone call (not a web call, which the store already sees whole, nor an outbound one). */
export function inboundPhone(conv: any): boolean {
  const p = conv?.metadata?.phone_call;
  if (p && typeof p === "object") return !p.direction || p.direction === "inbound";
  return PHONE_SOURCE.test(String(conv?.metadata?.conversation_initiation_source ?? ""));
}

export async function phoneMissed(o: { db: DB; key: () => Promise<string | undefined>; now?: () => number; days?: number; fetch?: Fetcher }): Promise<PhoneMissed> {
  const days = Math.max(1, Math.min(30, o.days ?? 7));
  const now = (o.now ?? Date.now)();
  const since = Math.floor(now / 1000) - days * 86_400;
  const get: Fetcher = o.fetch ?? ((u, i) => fetch(u, i));
  const k = await o.key();
  if (!k) throw new Error("no ElevenLabs key");
  const h = { headers: { "xi-api-key": k }, signal: AbortSignal.timeout(20_000) };
  // a conversation the store already holds was counted there: never twice
  const known = new Set((o.db.prepare("SELECT conv FROM clinic_calls WHERE conv IS NOT NULL").all() as { conv: string }[]).map((r) => r.conv));
  const agents = receptionAgents(o.db);
  const out: PhoneMissed = { days, agents: agents.length, clinics: {}, errors: 0, listed: 0, read: 0, sources: {}, numbers: {}, numbersAll: 0 };
  const record = async (id: string) => {
    const d = await get(`${API}/${encodeURIComponent(id)}`, h).catch(() => undefined);
    if (!d?.ok) {
      out.errors++;
      return undefined;
    }
    out.read++;
    const conv = await d.json().catch(() => undefined);
    const src = String(conv?.metadata?.conversation_initiation_source ?? "unknown").slice(0, 40);
    out.sources[src] = (out.sources[src] ?? 0) + 1;
    return conv;
  };
  // a phone call can only reach her on a number ElevenLabs holds for her agent
  const bySlug = new Map(agents.map((a) => [a.agent, a.slug]));
  const nums = await get("https://api.elevenlabs.io/v1/convai/phone-numbers", h).catch(() => undefined);
  if (nums?.ok) {
    const list = await nums.json().catch(() => []);
    const all = (Array.isArray(list) ? list : list?.phone_numbers ?? []) as any[];
    out.numbersAll = all.length;
    for (const n of all) {
      const slug = bySlug.get(String(n?.assigned_agent?.agent_id ?? ""));
      if (slug) out.numbers[slug] = (out.numbers[slug] ?? 0) + 1;
    }
  } else out.errors++;
  for (const { slug, agent } of agents) {
    let cursor = "";
    for (let page = 0; page < 10; page++) {
      const q = new URLSearchParams({ agent_id: agent, call_start_after_unix: String(since), page_size: "100" });
      if (cursor) q.set("cursor", cursor);
      const r = await get(`${API}?${q}`, h).catch(() => undefined);
      if (!r?.ok) {
        out.errors++;
        break;
      }
      const body = await r.json().catch(() => ({}));
      for (const it of (body?.conversations ?? []) as any[]) {
        const id = String(it?.conversation_id ?? "");
        if (!id || Number(it?.start_time_unix_secs ?? 0) < since) continue;
        out.listed++;
        if (known.has(id)) continue;
        // a call with several turns had her first message: only the short ones need their record read
        if (Number(it?.message_count ?? 0) > 3 && it?.status !== "failed") continue;
        const conv = await record(id);
        if (!inboundPhone(conv)) continue;
        if (!agentSpoke(conv)) out.clinics[slug] = (out.clinics[slug] ?? 0) + 1;
      }
      if (!body?.has_more || !body?.next_cursor) break;
      cursor = String(body.next_cursor);
    }
  }
  return out;
}
