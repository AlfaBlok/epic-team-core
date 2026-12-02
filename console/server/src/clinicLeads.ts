import fs from "node:fs";
import path from "node:path";
import type { FileWrite } from "./clinicFollowUp.js";
import { repoFileWriter } from "./clinicFollowUp.js";

/**
 * Each call qualifies the lead (the owner's live call 27 Nov, call_065c7b6e: "estar listo para hacer
 * esta promo concreta para esta audiencia concreta"; his 13:02Z words: "capture requirements ... look at all of it in
 * aggregate").
 *
 *   a posted letter's code ──▶ the call page ?c=<code> ──▶ a call with the rep ──▶ qualify_lead (who answered, what
 *        they ask, what they need, their answer) ──▶ the call's note in the console (clinic_bookings, kind lead)
 *                                                  └──▶ the letter's row in the Dental clinics table gets `Called` only
 *
 * A call never fills a record from what the caller says (the owner, vn_9fe9b8c4 1 Dec: "we just collect the message
 * ... we don't update any records"): no new row, no Status moved, no cell written from their words. A call with a code
 * that a row carries points that row at the call (`Called` = day and call id); every other call is its note and no
 * more. When the rep never called qualify_lead, the call's end notes what the caller asked from the transcript.
 *
 * Never a made-up row in the real list (the owner 29 Nov: "Are these made up or real?"): a call never makes a row.
 */

export const LEAD_COLUMNS = [
  "Name",
  "Status",
  "Code",
  "City",
  "Postal address",
  "Company or sole trader",
  "Robinson checked",
  "Source",
  "Posted",
  "Scanned",
  "Called",
  "Who answered",
  "Questions",
  "Needs",
  "Answer",
];
export const LEAD_FILE = "docs/trackers/voice-clinic/dental-clinics.csv";

export interface Lead {
  call: string;
  /** the letter's code the call page was opened with. */
  code?: string;
  clinic?: string;
  city?: string;
  /** dueño, recepcionista, otra persona (with the role said), no lo dijo. */
  who: string;
  asks: string;
  needs: string;
  /** sí, quizá, no, or what the caller said. */
  answer: string;
  /** AAAA-MM-DD of the call. */
  day: string;
  /** the call was made on a made-up demo clinic's page (clinic.madeUp). */
  demo?: boolean;
}

/** one cell: one line, no markup, at most `n` characters (a caller's words are data, never markup). */
export const leadCell = (s: unknown, n = 300) =>
  String(s ?? "")
    .replace(/[\r\n\t`<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, n);

const plain = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();

/** who answered, in the table's three words (the owner's): dueño, recepcionista or otra persona (its role kept). */
export function whoAnswered(said: string): string {
  const t = plain(said);
  if (!t) return "no lo dijo";
  if (/\b(duen|propietari|director|directora|gerente|socio|socia|owner|titular)/.test(t)) return "dueño";
  if (/\b(recepcion|recepcionista|receptionist|secretari)/.test(t)) return "recepcionista";
  if (/no lo (dijo|se)|desconocid/.test(t)) return "no lo dijo";
  return `otra persona: ${leadCell(said, 60)}`;
}

/** the caller's questions from a call's text: their lines that ask something, joined. */
export function questionsIn(transcript: { who: string; text: string }[]): string {
  const asks = transcript
    .filter((l) => l.who !== "voice")
    .map((l) => leadCell(l.text, 200))
    .filter((t) => /[?¿]/.test(t) || /^(cu[aá]nto|c[oó]mo|qu[eé]|d[oó]nde|cu[aá]ndo|puede|se puede|tiene)\b/i.test(t));
  return leadCell(asks.join(" / "), 600);
}

// ---------- the table as csv (the same dialect scripts/trackers.py writes: Python's csv, \n line ends) ----------

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let f = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') {
        f += '"';
        i++;
      } else if (ch === '"') q = false;
      else f += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") {
      row.push(f);
      f = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(f);
      rows.push(row);
      row = [];
      f = "";
    } else f += ch;
  }
  if (f !== "" || row.length) {
    row.push(f);
    rows.push(row);
  }
  return rows.filter((r) => r.length > 1 || r[0] !== "");
}

const csvField = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
export const toCsv = (rows: string[][]) => rows.map((r) => r.map(csvField).join(",")).join("\n") + "\n";

/**
 * The table with this call pointed at: only the row its posted letter's code names gets the call's day and id in
 * `Called`, and nothing else. A call never makes a row, never moves a Status, never fills a cell from what the caller
 * said (the owner, vn_9fe9b8c4: "we just collect the message ... we don't update any records"): who answered, their
 * questions, needs and answer are the call's own note in the console (clinic_bookings, kind lead), where staff read it.
 * `row` is undefined (and the text unchanged) when no row carries the code.
 */
export function withLead(text: string | undefined, lead: Lead): { text: string | undefined; row?: string } {
  if (!text || !lead.code) return { text };
  const all = parseCsv(text);
  const head = all[0] ?? [];
  const at = (c: string) => head.indexOf(c);
  if (at("Code") < 0 || at("Called") < 0) return { text };
  const rows = all.slice(1).map((r) => head.map((_, i) => r[i] ?? ""));
  const i = rows.findIndex((r) => plain(r[at("Code")]) !== "" && plain(r[at("Code")]) === plain(lead.code!));
  if (i < 0) return { text };
  rows[i][at("Called")] = `${lead.day} ${lead.call}`;
  return { text: toCsv([head, ...rows]), row: rows[i][at("Name")] };
}

export interface LeadsDeps {
  /** the checkout the table lives in (the home repo); undefined = no table, the lead stays in the console only. */
  repoDir: () => string | undefined;
  /** the table's path in that checkout (default LEAD_FILE; tests point it elsewhere). */
  rel?: string;
  write?: FileWrite;
  log?: (m: string) => void;
}

export function createLeads(d: LeadsDeps) {
  const write = d.write ?? repoFileWriter();
  const log = d.log ?? ((m: string) => console.warn(m));
  const rel = d.rel ?? LEAD_FILE;
  /** the table as it stands, or undefined. */
  const text = (): string | undefined => {
    const repo = d.repoDir();
    if (!repo) return undefined;
    try {
      return fs.readFileSync(path.join(repo, rel), "utf8");
    } catch {
      return undefined;
    }
  };
  return {
    /** the table's rows (the console's view and the tests). */
    rows(): Record<string, string>[] {
      const repo = d.repoDir();
      if (!repo) return [];
      try {
        const [head, ...rest] = parseCsv(fs.readFileSync(path.join(repo, rel), "utf8"));
        return rest.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
      } catch {
        return [];
      }
    },
    /** one call's lead into the table (committed and pushed, one at a time); resolves with what was written. */
    land(lead: Lead): Promise<{ state: string; row?: string }> {
      const repo = d.repoDir();
      if (!repo) return Promise.resolve({ state: "no_table" });
      // only a call opened from a posted letter points at a row; any other call is its note in the console and no more
      if (!lead.code || !withLead(text(), lead).row) return Promise.resolve({ state: "note_only" });
      let row: string | undefined;
      return write(
        repo,
        rel,
        (cur) => {
          const w = withLead(cur, lead);
          row = w.row;
          if (w.text === undefined || !w.row) throw new Error(`no row with code ${leadCell(lead.code, 20)}`);
          return w.text;
        },
        `Clinic call ${lead.call} pointed at the row of code ${leadCell(lead.code, 20)} in the Dental clinics table (via console)`,
      )
        .then((w) => {
          if (w.state === "failed") log(`clinic lead ${lead.call}: ${w.detail}`);
          return { state: w.state, row };
        })
        .catch((e) => {
          log(`clinic lead ${lead.call}: ${(e as Error).message}`);
          return { state: "failed" };
        });
    },
  };
}
export type Leads = ReturnType<typeof createLeads>;
