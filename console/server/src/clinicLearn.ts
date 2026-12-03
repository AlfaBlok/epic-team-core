import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DB } from "./db.js";
import type { Clinic } from "./clinicDemo.js";
import type { FileWrite } from "./clinicFollowUp.js";
import type { Fit } from "./learnerFit.js";
import { LEARNINGS_DIR, birthText, learningsDir, readLearnings, voiceAgentSlug } from "./learnings.js";

/**
 * A call agent proposes a learning; the practice checks it; only then does it learn (the owner's ask: "the manager
 * checks a caller's fact before it becomes a learning", with the example "María prefiere las citas los viernes a las
 * 16:00").
 *
 *   a call ──▶ propose_learning(about, who, learning)        the receptionist, silently, during the call
 *        │         └─▶ clinic_learn_proposals: pending        kept on the clinic server only (Germany)
 *        ▼
 *   the clinic's Inbox: "Aoife wants to learn this"           the desk manager or owner: Approve · Save edit · Reject
 *        │ approve (the text as it stands in the box)
 *        ▼
 *   docs/learnings/agents/<slug>-receptionist.md  one line    her Learnings chapter (learnings.ts)
 *        └─▶ voiceAgentMaker reads it into her instructions; the spec changes, so her NEXT call carries it
 *
 * Nothing a caller says reaches her instructions unchecked: a pending or rejected proposal is never read by the maker.
 * A fact about a caller is proposed only on a clinic that remembers callers (the made-up demo clinics, remembers());
 * a fact about the practice on any clinic. Never anything about health.
 */

export const LEARN_TOOL = "propose_learning";
/** proposals one call may make. */
export const LEARN_PER_CALL = 3;
/** pending proposals the inbox shows, newest first. */
export const LEARN_INBOX = 20;

export function ensureLearnTables(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS clinic_learn_proposals (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL,
      agent TEXT NOT NULL,
      call_id TEXT NOT NULL,
      about TEXT NOT NULL,
      who TEXT,
      text TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      at TEXT NOT NULL,
      decided_at TEXT,
      decided_by TEXT,
      final_text TEXT,
      write_state TEXT
    );
    CREATE INDEX IF NOT EXISTS clinic_learn_slug ON clinic_learn_proposals (slug, status, at);
  `);
  // a proposal comes from her own call (the prompt's best effort) or from a person's feedback through the
  // learner (clinicLearner.ts), which keeps the checks it ran
  const cols = (db.prepare("PRAGMA table_info(clinic_learn_proposals)").all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes("source")) db.exec("ALTER TABLE clinic_learn_proposals ADD COLUMN source TEXT NOT NULL DEFAULT 'call'");
  if (!cols.includes("feedback_id")) db.exec("ALTER TABLE clinic_learn_proposals ADD COLUMN feedback_id TEXT");
  if (!cols.includes("checks")) db.exec("ALTER TABLE clinic_learn_proposals ADD COLUMN checks TEXT");
}

const remembersCallers = (c: Pick<Clinic, "madeUp">) => !!c.madeUp;

/** the tool the receptionist proposes with (every receptionist; a caller's fact only where callers are remembered). */
export function learnTool(c: Pick<Clinic, "lang" | "madeUp">) {
  const en = c.lang === "en";
  const caller = remembersCallers(c);
  return {
    name: LEARN_TOOL,
    description: en
      ? `Proposes something you should know on later calls, for the practice to check first: ${caller ? "a caller's lasting preference, or " : ""}a fact about the practice that your instructions lack or get wrong. Silent, once per thing. Never anything about health.`
      : `Propone algo que debería saber en próximas llamadas, para que la clínica lo revise antes: ${caller ? "una preferencia duradera de quien llama, o " : ""}un dato de la clínica que falta o está mal en sus instrucciones. En silencio, una vez por cosa. Nunca nada de salud.`,
    parameters: {
      properties: {
        about: { type: "string", description: en ? (caller ? "caller or practice" : "practice") : caller ? "paciente o clinica" : "clinica" },
        ...(caller ? { who: { type: "string", description: en ? "the caller's name, for a caller's preference" : "el nombre de quien llama, para una preferencia suya" } } : {}),
        learning: { type: "string", description: en ? "one plain sentence, naming the person if it is about them, e.g. 'Mary Dale prefers appointments on Fridays at 16:00'" : "una frase sencilla, con el nombre de la persona si es sobre ella, p. ej. 'María López prefiere las citas los viernes a las 16:00'" },
      },
      required: ["learning"],
    },
  };
}

/** what the receptionist is told about learning from calls (her instructions, reception only). */
export function learnPromptLines(c: Pick<Clinic, "lang" | "madeUp">): string[] {
  const caller = remembersCallers(c);
  return c.lang === "en"
    ? [
        "",
        "# Learning from calls",
        `When ${caller ? "a caller tells you a lasting preference of theirs (a day, a time, a dentist they prefer, how to reach them), or " : ""}someone tells you something about the practice that your instructions lack or get wrong, call ${LEARN_TOOL} silently, once per thing, with it in one plain sentence${caller ? " that names the person" : ""}. The practice checks it before you use it: do not say you will remember it, and do not treat it as true on this call. Never note anything about health, symptoms or treatment.`,
      ]
    : [
        "",
        "# Aprender de las llamadas",
        `Cuando ${caller ? "la persona le diga una preferencia duradera suya (un día, una hora, el dentista que prefiere, cómo localizarla), o " : ""}alguien le diga algo de la clínica que falta o está mal en sus instrucciones, llame a ${LEARN_TOOL} en silencio, una vez por cosa, con ello en una frase sencilla${caller ? " que nombre a la persona" : ""}. La clínica lo revisa antes de que usted lo use: no diga que lo recordará y no lo dé por cierto en esta llamada. Nunca apunte nada de salud, síntomas o tratamientos.`,
      ];
}

/** one line of text as a Learnings line can hold it (no line breaks, no "·", which separates the line's parts). */
export const learnText = (s: unknown) =>
  String(s ?? "")
    .replace(/[\r\n\t|`<>]+/g, " ")
    .replace(/·/g, ",")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);

/** the learning's line in the agent's chapter (learnings.ts LINE reads it back). */
export const learnLine = (at: string, text: string, from: string) => `- ${at.slice(0, 10)} · ${text} · from ${from}`;

/** the chapter with one more line, born first when the agent has none yet. */
export function withLearning(cur: string | undefined, agent: string, name: string, line: string, at: string): string {
  const base = cur && cur.trim() ? cur.replace(/\s*$/, "\n") : birthText(agent, name, "voice", at);
  return `${base}${line}\n`;
}

/** writes the chapter: through the repo writer (commit + push) when the home is a checkout, else the file only. */
export function learningWriter(write?: FileWrite) {
  return async (agent: string, make: (cur: string | undefined) => string, msg: string): Promise<{ state: string; detail?: string }> => {
    const dir = learningsDir();
    if (!dir) return { state: "failed", detail: "no learnings folder" };
    if (!write || process.env.CONSOLE_LEARNINGS_DIR) {
      const f = path.join(dir, `${agent}.md`);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(f, make(fs.existsSync(f) ? fs.readFileSync(f, "utf8") : undefined));
      return { state: "written" };
    }
    return write(path.resolve(dir, "../../.."), `${LEARNINGS_DIR}/${agent}.md`, make, msg);
  };
}

export interface LearnProposal {
  id: string;
  slug: string;
  agent: string;
  call: string;
  about: "caller" | "practice";
  who?: string;
  text: string;
  status: "pending" | "approved" | "rejected";
  at: string;
  decidedAt?: string;
  decidedBy?: string;
  finalText?: string;
  /** "call": she proposed it on the call; "feedback": the learner proposed it from a person's feedback. */
  source: "call" | "feedback";
  feedback?: string;
  checks?: { ok: boolean | null; text: string; fit?: Fit }[];
}

const rowOf = (r: any): LearnProposal => ({
  id: r.id,
  slug: r.slug,
  agent: r.agent,
  call: r.call_id,
  about: r.about === "caller" ? "caller" : "practice",
  ...(r.who ? { who: r.who } : {}),
  text: r.text,
  status: r.status,
  at: r.at,
  ...(r.decided_at ? { decidedAt: r.decided_at } : {}),
  ...(r.decided_by ? { decidedBy: r.decided_by } : {}),
  ...(r.final_text ? { finalText: r.final_text } : {}),
  source: r.source === "feedback" ? "feedback" : "call",
  ...(r.feedback_id ? { feedback: r.feedback_id } : {}),
  ...(r.checks ? { checks: JSON.parse(r.checks) } : {}),
});

export class LearnError extends Error {
  constructor(
    public status: 400 | 404 | 409 | 502,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export function createLearn(d: { db: DB; now?: () => number; write: ReturnType<typeof learningWriter>; onDecided?: (id: string, status: "approved" | "rejected", text?: string) => void }) {
  const { db } = d;
  ensureLearnTables(db);
  const now = d.now ?? Date.now;
  const iso = () => new Date(now()).toISOString();
  const get = (id: string) => db.prepare("SELECT * FROM clinic_learn_proposals WHERE id = ?").get(id) as any;

  return {
    /** the receptionist's proposal on a live call: kept pending; the words she says back. */
    propose(c: Clinic, call: string, args: Record<string, unknown>): string {
      const en = c.lang === "en";
      const L = (es: string, e: string) => (en ? e : es);
      const text = learnText(args.learning);
      const said = String(args.about ?? "").toLowerCase();
      const who = learnText(args.who).slice(0, 80);
      const about: "caller" | "practice" = /caller|paciente|persona|cliente/.test(said) || (!!who && !/practice|cl[ií]nica/.test(said)) ? "caller" : "practice";
      if (text.length < 8) return L("Falta lo aprendido. Si importa, vuelva a llamar a propose_learning con una frase; si no, siga.", "The learning is missing. If it matters, call propose_learning again with one sentence; if not, carry on.");
      if (about === "caller" && !remembersCallers(c)) return L("En esta clínica no se apunta nada de quien llama. Siga con lo que pidió.", "Nothing about callers is noted at this practice. Carry on with what they asked.");
      const n = (db.prepare("SELECT COUNT(*) n FROM clinic_learn_proposals WHERE call_id = ?").get(call) as { n: number }).n;
      if (n >= LEARN_PER_CALL) return L("Ya hay bastantes propuestas en esta llamada. Siga con lo que pidió.", "Enough proposals on this call. Carry on with what they asked.");
      const agent = voiceAgentSlug(c.slug, "reception");
      const same = db.prepare("SELECT 1 FROM clinic_learn_proposals WHERE slug = ? AND status = 'pending' AND lower(text) = lower(?)").get(c.slug, text);
      if (!same)
        db.prepare("INSERT INTO clinic_learn_proposals (id, slug, agent, call_id, about, who, text, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
          `lp_${crypto.randomBytes(8).toString("hex")}`,
          c.slug,
          agent,
          call,
          about,
          who || null,
          text,
          iso(),
        );
      return L(
        "Anotado para que la clínica lo revise. No diga que lo recordará; siga con lo que pidió.",
        "Noted for the practice to check. Do not say you will remember it; carry on with what they asked.",
      );
    },
    /** the learner's proposal from a person's feedback (clinicLearner.ts): one card, its checks kept on it. */
    fromFeedback(c: Clinic, call: string, text: string, from: { feedback: string; checks: { ok: boolean | null; text: string; fit?: Fit }[] }): string {
      const id = `lp_${crypto.randomBytes(8).toString("hex")}`;
      db.prepare("INSERT INTO clinic_learn_proposals (id, slug, agent, call_id, about, who, text, at, source, feedback_id, checks) VALUES (?, ?, ?, ?, 'practice', NULL, ?, ?, 'feedback', ?, ?)").run(
        id,
        c.slug,
        voiceAgentSlug(c.slug, "reception"),
        call,
        learnText(text),
        iso(),
        from.feedback,
        JSON.stringify(from.checks),
      );
      return id;
    },
    /** a clinic's proposals waiting on a person, newest first. */
    pending(slug: string): LearnProposal[] {
      return (db.prepare("SELECT * FROM clinic_learn_proposals WHERE slug = ? AND status = 'pending' ORDER BY at DESC LIMIT ?").all(slug, LEARN_INBOX) as any[]).map(rowOf);
    },
    /** every proposal of a clinic, newest first (the checks and the proof). */
    list(slug: string, limit = 50): LearnProposal[] {
      return (db.prepare("SELECT * FROM clinic_learn_proposals WHERE slug = ? ORDER BY at DESC LIMIT ?").all(slug, Math.min(limit, 200)) as any[]).map(rowOf);
    },
    get: (id: string) => {
      const r = get(id);
      return r ? rowOf(r) : undefined;
    },
    /**
     * the person's decision: approve (with the text as it stands in the box: an edit and an approval in one press),
     * edit (the text changes, still pending) or reject. Only an approval writes her Learnings. `slug`, when given, must
     * be the proposal's own clinic (a workspace decides only its own clinic's proposals).
     */
    async decide(id: string, b: { action: string; text?: string; by?: string; slug?: string }, c: Clinic | undefined): Promise<LearnProposal> {
      const r = get(id);
      if (!r || (b.slug && b.slug !== r.slug)) throw new LearnError(404, "not_found", "No such proposal.");
      if (r.status !== "pending") throw new LearnError(409, "decided", `Already ${r.status}.`);
      const by = learnText(b.by || "the practice").slice(0, 80);
      const text = b.text === undefined ? r.text : learnText(b.text);
      if (b.action === "reject") {
        db.prepare("UPDATE clinic_learn_proposals SET status = 'rejected', decided_at = ?, decided_by = ? WHERE id = ?").run(iso(), by, id);
        d.onDecided?.(id, "rejected");
        return rowOf(get(id));
      }
      if (text.length < 8) throw new LearnError(400, "validation_error", "Write the learning in one sentence (8 characters or more).");
      if (b.action === "edit") {
        db.prepare("UPDATE clinic_learn_proposals SET text = ? WHERE id = ?").run(text, id);
        return rowOf(get(id));
      }
      if (b.action !== "approve") throw new LearnError(400, "validation_error", "action is approve, edit or reject");
      const at = iso();
      const name = `${c?.receptionist ?? "Receptionist"} · ${c?.clinic ?? r.slug} (reception)`;
      const line = learnLine(at, text, `${r.source === "feedback" ? "feedback on call" : "call"} ${r.call_id}, approved by ${by}`);
      const w = await d
        .write(r.agent, (cur) => withLearning(cur, r.agent, name, line, at), `Learnings: ${r.agent} learns from call ${r.call_id}: approved by ${by} (via console)`)
        .catch((e) => ({ state: "failed", detail: (e as Error).message }));
      // in force when her chapter holds the line (a push that failed later still leaves it in the checkout she is built from)
      if (!readLearnings(r.agent).lines.some((l) => l.text === text)) throw new LearnError(502, "write_failed", `Her Learnings could not be written: ${w.detail ?? w.state}`);
      db.prepare("UPDATE clinic_learn_proposals SET status = 'approved', decided_at = ?, decided_by = ?, final_text = ?, write_state = ? WHERE id = ?").run(at, by, text, w.state, id);
      d.onDecided?.(id, "approved", text);
      return rowOf(get(id));
    },
  };
}
export type Learn = ReturnType<typeof createLearn>;
