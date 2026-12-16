import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { DB } from "../db.js";
import { treeOff, type TreeOff } from "../adapters/treeOff.js";

/**
 * One request, one ticket row (a part of the kernel; the owner's note of 22 Nov: "We were working on this big ticket,
 * dealing with tickets not getting lost. I think that ticket itself got lost."). A request is one input of the owner's: a line he types in a chat, a voice note. Each has one id, read from
 * the request id the console sent it with (inside the T3 item id), the same rule as the hosted request check `request_id`:
 *   ch_<8 hex>  a typed line (`chat-<uuid>`, `chat-files-<uuid>`)
 *   vn_<8 hex>  a voice note recorded in the console (`voice-note-chat-vn_…`, `voice-spill-vn_…`, `note-touch-vn_…`)
 *   e-<6 hex>   a voice note relayed from the memory service (`<memory>-…-Log-<day>.md-e-…`)
 * Relays between desks, console lines and agents' sends are no request (undefined).
 *
 * Where a request landed is read from the epic files themselves (the repo is the only source, L-45): the ticket rows
 * whose line holds its id, else a Decisions line naming exactly one row of that epic.
 */
export type RequestRow = { code: string; repo: string; path: string; status?: string; title?: string };

const CODES = /(?:\b(?:[Ff]ollow-up of|of|from|see|in|by|on)\s+)?\(?\b(?:E\d+|EPIC-\d+|ROOT|TAX|M\d+|[A-Z]{1,6}\d*)-(?:S|A|T|G)\d+[a-z]?\b\)?/g;
/**
 * The task's name in his words, for the line under his message (the owner, 22 Nov: "I've read this several times and I
 * don't know what you're talking about"): the card's `name`, else its `title`, else the row's title up to its first stop;
 * no row codes, at most about 60 characters.
 */
export function plainTitle(card: string | undefined, rowTitle: string | undefined): string | undefined {
  const fm = card?.startsWith("---") ? card.slice(3, card.indexOf("\n---", 3) > 0 ? card.indexOf("\n---", 3) : undefined) : "";
  const field = (k: string) => new RegExp(`^${k}:\\s*(.+)$`, "m").exec(fm ?? "")?.[1]?.trim().replace(/^["']|["']$/g, "");
  let t = field("name") || field("title") || (rowTitle ?? "").replace(CODES, "").replace(/^[\s,:;.-]+/, "").split(/ Core: |\. |: | — | \| | \(/)[0];
  t = t.replace(CODES, "").replace(/\s{2,}/g, " ").replace(/^[\s,:;.-]+|[\s,:;.-]+$/g, "").replace(/\.$/, "");
  if (!t) return undefined;
  if (t.length > 60) t = `${t.slice(0, 58).replace(/\s+\S*$/, "")}…`;
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** the second line of a call's whole-transcript post (voice/voice.ts wholeCallText): that post is his request. */
export const CALL_WHOLE_LEAD = "Every word of this call";
// the console's own lines, the same list as the hosted check (scripts/request_rows.py NOT_HIS): the files notice before his
// voice note (the note is the request), a sign-up notice, the old call record ("Record only"; a whole-call post, whose second
// line starts CALL_WHOLE_LEAD, is his request), the after-call check and a card note shown in his chat (the card's
// press already carries it to its row)
const NOT_HIS =
  /^\s*(?:↔|🎙 Your note on a card \(|🗂|\[[a-z][a-z -]*\]|From the E\d+-S\d+ worker|❓ Mac ticket question|Files for my voice note, which follows|New sign-up on |📞 Call with the desk(?![^\n]*\nEvery word of this call)|📞 After the call|EpicTeam call \(voice call with the desk)/;

/**
 * a user-role line in his desk chat that the console wrote, not him (E942-S173, the E942-S141 audit: of 778 chat lines in 72 h
 * only 157 were his; one alert came back 58 times in 50 minutes): a relay receipt (`↔ Passed to the … desk`), a desk note
 * passed in that quotes none of his words, a held batch, a note-touch list, a step, a Mac question, a worker's relay.
 * His own words passed in (`↔ From the … desk` quoting him, `📎 Also in this note`) stay his.
 * The Chat folds these with the desk's reply to them; the chat copy names them `Console`, not him.
 */
const CONSOLE_HEAD = /^\s*(?:↔ Passed to the |🗂|\[[a-z][a-z -]*\]|From the E\d+-S\d+ worker|❓ Mac ticket question|New sign-up on )/u;
export function consoleLine(text = ""): boolean {
  if (/^\s*↔ From the /u.test(text)) return !/His words:/.test(text);
  return CONSOLE_HEAD.test(text);
}

export function requestIdOf(itemId: string | undefined, text = ""): string | undefined {
  if (!itemId) return undefined;
  let m = itemId;
  for (let i = 0; i < 2; i++) {
    try {
      m = decodeURIComponent(m);
    } catch {
      break;
    }
  }
  const [before, after] = m.includes("thread-send:") ? [m.slice(0, m.indexOf("thread-send:")), m.slice(m.indexOf("thread-send:") + 12)] : ["", m];
  if (!before.includes("client")) return undefined; // an agent's send, not from his screen
  if (after.startsWith("desk-cross-") || after.startsWith("desk-send-")) return undefined;
  if (NOT_HIS.test(text)) return undefined;
  // a call's whole transcript: one request, the call id 
  const call = /^voice-transcript-whole-(call_[0-9a-f]{8})$/.exec(after);
  if (call) return call[1];
  const vn = /vn_[0-9a-f]{8}/.exec(after);
  if (vn) return vn[0];
  const e = /\.md-(e-[0-9a-f]{6})$/.exec(after);
  if (e) return e[1];
  const ch = /^(?:note-touch-)?chat(?:-files)?-([0-9a-f]{8})/.exec(after);
  if (ch) return `ch_${ch[1]}`;
  return `ch_${createHash("sha1").update(after).digest("hex").slice(0, 8)}`;
}

// a call id counts only as `request call_…` (call ids are cited on many rows; the whole call is one request)
const REQ_ID = /\b(vn_[0-9a-f]{8}|ch_[0-9a-f]{8}|(?<=request )call_[0-9a-f]{8})\b|\^?\b(e-[0-9a-f]{6})\b/g;
const ROW_CODE = /\b((?:E\d+|EPIC-\d+|ROOT|TAX|M\d+|[A-Z]{1,6}\d*)-(?:S|A|T|G)\d+[a-z]?)\b/g;
// a ledger row code, the same as the hosted check (LEDGER_CODE): a code with no S, A, T or G before its number counts too
const ROW_CODE_FULL = /^(?:E\d+|EPIC-\d+|ROOT|TAX|M\d+|[A-Z]{1,6}\d*)-(?:S|A|T|G)?\d+[a-z]?$/;
const SPINE_DIRS = ["docs/spines", "spines", "docs/epics"];
const STATUS = /^(ready|draft|doing|active|in[ _-]?progress|review|blocked|monitoring|done|parked|superseded|folded|claimed|rework|closed|approved)/i;
const cellsOf = (line: string) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split(" | ").map((c) => c.trim());

/** every request id held in one epic file: id -> rows (row lines first; a one-row Decisions line only when no row line holds it). */
export function requestRowsIn(text: string, repo: string, rel: string): Map<string, { rows: RequestRow[]; onRow: boolean }> {
  const lines = text.split("\n");
  const ledger = new Map<string, string[]>();
  for (const ln of lines) {
    if (!ln.startsWith("| ") || ln.split(" | ").length < 5) continue;
    const c = cellsOf(ln);
    if (ROW_CODE_FULL.test(c[0])) ledger.set(c[0], c);
  }
  const out = new Map<string, { rows: RequestRow[]; onRow: boolean }>();
  if (!ledger.size) return out;
  for (const ln of lines) {
    if (!ln.startsWith("| ")) continue;
    const ids = [...ln.matchAll(REQ_ID)].map((m) => m[1] ?? m[2]);
    if (!ids.length) continue;
    const c0 = cellsOf(ln)[0];
    let code: string | undefined;
    let onRow = false;
    if (ledger.has(c0)) {
      code = c0;
      onRow = true;
    } else {
      const named = new Set([...ln.matchAll(ROW_CODE)].map((m) => m[1]).filter((c) => ledger.has(c)));
      if (named.size === 1) code = [...named][0];
    }
    if (!code) continue;
    const cells = ledger.get(code)!;
    const status = cells.slice(3, 7).find((c) => STATUS.test(c))?.split(" ")[0];
    const title = plainTitle(undefined, cells[3]);
    for (const id of ids) {
      const cur = out.get(id) ?? { rows: [], onRow: false };
      if (onRow && !cur.onRow) cur.rows = cur.rows.filter(() => false); // a row line beats a Decisions line
      if (onRow || !cur.onRow) {
        if (!cur.rows.some((r) => r.code === code && r.repo === repo)) cur.rows.push({ code, repo, path: rel, ...(status ? { status } : {}), ...(title ? { title } : {}) });
        cur.onRow ||= onRow;
      }
      out.set(id, cur);
    }
  }
  return out;
}

/** the ticket lines of one epic file quoting runs of his words (a row line, or a Decisions line naming exactly one row). */
export function wordsIn(
  text: string,
  repo: string,
  rel: string,
  bySh: Map<string, Set<string>>,
  shRows: Map<string, Set<string>>,
  byWords: Map<string, Map<string, { row: RequestRow; sh: Set<string> }>>,
): void {
  const lines = text.split("\n");
  const ledger = new Map<string, string[]>();
  for (const ln of lines) {
    if (!ln.startsWith("| ") || ln.split(" | ").length < 5) continue;
    const c = cellsOf(ln);
    if (ROW_CODE_FULL.test(c[0])) ledger.set(c[0], c);
  }
  if (!ledger.size) return;
  for (const ln of lines) {
    if (!ln.startsWith("| ")) continue;
    const hits = new Map<string, Set<string>>();
    for (const sh of shinglesOf(normWords(ln))) {
      const ids = bySh.get(sh);
      if (ids) for (const id of ids) (hits.get(id) ?? hits.set(id, new Set()).get(id)!).add(sh);
    }
    if (!hits.size) continue;
    const c0 = cellsOf(ln)[0];
    let code: string | undefined = ledger.has(c0) ? c0 : undefined;
    if (!code) {
      const named = new Set([...ln.matchAll(ROW_CODE)].map((m) => m[1]).filter((c) => ledger.has(c)));
      if (named.size === 1) code = [...named][0];
    }
    if (!code) continue;
    const key = `${repo}/${code}`;
    const cells = ledger.get(code)!;
    const status = cells.slice(3, 7).find((c) => STATUS.test(c))?.split(" ")[0];
    const title = plainTitle(undefined, cells[3]);
    for (const [id, shs] of hits) {
      for (const sh of shs) (shRows.get(sh) ?? shRows.set(sh, new Set()).get(sh)!).add(key);
      const m = byWords.get(id) ?? byWords.set(id, new Map()).get(id)!;
      const x = m.get(key) ?? m.set(key, { row: { code, repo, path: rel, ...(status ? { status } : {}), ...(title ? { title } : {}) }, sh: new Set() }).get(key)!;
      for (const sh of shs) x.sh.add(sh);
    }
  }
}

function spineFiles(repoDir: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let ents: fs.Dirent[];
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && e.name.endsWith(".md")) out.push(p);
    }
  };
  for (const d of SPINE_DIRS) walk(path.join(repoDir, d));
  // an epic kept outside those folders (an EPIC file in docs/, EPIC.md at the top, docs/travel/TRAVEL_SPINE.md): a file with an
  // Issue Ledger at the repo top, in docs/, or named for a spine or epic one folder under docs/ (the hosted check reads the same)
  const top = (dir: string, named: boolean) => {
    let ents: fs.Dirent[];
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      if (!e.isFile() || !e.name.endsWith(".md") || (named && !/spine|epic/i.test(e.name))) continue;
      const p = path.join(dir, e.name);
      try {
        if (fs.readFileSync(p, "utf8").includes("## Issue Ledger")) out.push(p);
      } catch {
        /* unreadable: skipped */
      }
    }
  };
  top(repoDir, false);
  top(path.join(repoDir, "docs"), false);
  let subs: fs.Dirent[] = [];
  try {
    subs = fs.readdirSync(path.join(repoDir, "docs"), { withFileTypes: true });
  } catch {
    /* no docs folder */
  }
  for (const e of subs) if (e.isDirectory() && !SPINE_DIRS.includes(`docs/${e.name}`)) top(path.join(repoDir, "docs", e.name), true);
  return out;
}

/**
 * His words placed on a row (the same rule as the hosted check scripts/request_rows.py `homes`): a request no row line holds
 * by id still lands where a ticket line quotes 8 of his words in a row, counting only runs of his that sit on at most two
 * rows anywhere (boilerplate is not his). The desk often quotes a typed line without its id; without this the line under
 * his message said "Not picked up yet" while the check counted it placed.
 */
export const SHINGLE = 8;
const NOT_WORDS = /📎 Attachments \(\d+\):[\s\S]*$|Audio: https?:\/\/\S+|\(\d+ parts?\)/g;
const VOICE_HEAD = /^\s*🎙[^\n]*\n/;
export function normWords(s: string): string[] {
  return s.toLowerCase().replace(/[’‘]/g, "'").match(/[a-z0-9']+/g) ?? [];
}
export function shinglesOf(words: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i + SHINGLE <= words.length; i++) out.push(words.slice(i, i + SHINGLE).join(" "));
  return out;
}
/** his own words of a message: the voice note header, the audio link and the attachment notice dropped. */
export function hisWordsOf(text: string): string[] {
  return normWords(text.replace(VOICE_HEAD, "").replace(NOT_WORDS, " "));
}
export type Wanted = { id: string; words: string };

export type FileMatch = { req?: Map<string, { rows: RequestRow[]; onRow: boolean }>; shRows: Map<string, Set<string>>; byWords: Map<string, Map<string, { row: RequestRow; sh: Set<string> }>> };
const HOLDS_REQ_ID = /\b(?:vn_[0-9a-f]{8}|ch_[0-9a-f]{8}|call_[0-9a-f]{8}|e-[0-9a-f]{6})\b/;
/** one epic file matched against his recent words and request ids (on the tree worker thread when there is one). */
export function matchFile(text: string, repo: string, rel: string, bySh: Map<string, Set<string>>): FileMatch {
  const got: FileMatch = { shRows: new Map(), byWords: new Map() };
  if (bySh.size) wordsIn(text, repo, rel, bySh, got.shRows, got.byWords);
  if (HOLDS_REQ_ID.test(text)) got.req = requestRowsIn(text, repo, rel);
  return got;
}

/** the request ids of every epic file under the repos root, kept fresh in the background (a read never waits on a scan). */
export function createRequestRows(o: { reposRoot: () => string | undefined; wanted?: () => Wanted[]; ttlMs?: number; now?: () => number; off?: () => TreeOff | undefined }) {
  // reading and matching the changed files ran on the console's thread (wordsIn ~1.8 s per 4 min on production)
  const offOf = o.off ?? (() => (treeOff().available() ? treeOff() : undefined));
  const ttl = o.ttlMs ?? 120_000;
  const now = o.now ?? Date.now;
  let index = new Map<string, RequestRow[]>();
  let at = 0;
  let scanning: Promise<void> | undefined;
  /**
   * What each epic file gave the last scan, kept by its stamp (mtime and size) and his words' signature. The
   * scan ran every 2 min over every spine of every repo on the console's one thread (10.8 s of a 90 s live profile, the
   * biggest single blocker); now only a changed file, or a change in his recent words, is read and matched again.
   */
  type FileGot = { stamp: string; wantedKey: string; req?: Map<string, { rows: RequestRow[]; onRow: boolean }>; shRows: Map<string, Set<string>>; byWords: Map<string, Map<string, { row: RequestRow; sh: Set<string> }>> };
  const perFile = new Map<string, FileGot>();
  const scan = async () => {
    const root = o.reposRoot();
    if (!root) return;
    const next = new Map<string, { rows: RequestRow[]; onRow: boolean }>();
    // his recent requests by runs of 8 of his words, matched against every ticket line (a small index: his words, not the files)
    const bySh = new Map<string, Set<string>>();
    const wanted = o.wanted?.() ?? [];
    for (const w of wanted) for (const sh of shinglesOf(hisWordsOf(w.words))) (bySh.get(sh) ?? bySh.set(sh, new Set()).get(sh)!).add(w.id);
    const wantedKey = createHash("sha1").update(wanted.map((w) => `${w.id}\0${w.words}`).join("\u0001")).digest("hex");
    const seenFiles = new Set<string>();
    const shRows = new Map<string, Set<string>>(); // a run of his words -> the rows it sits on, anywhere
    const byWords = new Map<string, Map<string, { row: RequestRow; sh: Set<string> }>>(); // request -> row key -> the row and its runs
    let dirs: fs.Dirent[] = [];
    try {
      dirs = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      return;
    }
    const real = new Set<string>();
    for (const d of dirs) {
      if (d.name.startsWith(".")) continue;
      const repoDir = path.join(root, d.name);
      // a repo linked in from another disk counts like one checked out here;
      // a worktree (its .git a file) and a second link to the same folder are read once, through the main clone
      try {
        if (!(d.isDirectory() || (d.isSymbolicLink() && fs.statSync(repoDir).isDirectory()))) continue;
        if (fs.lstatSync(path.join(repoDir, ".git"), { throwIfNoEntry: false })?.isFile()) continue;
        const rp = fs.realpathSync(repoDir);
        if (real.has(rp)) continue;
        real.add(rp);
      } catch {
        continue;
      }
      for (const f of spineFiles(repoDir)) {
        const key = `${d.name}\0${f}`;
        seenFiles.add(key);
        let stamp: string;
        try {
          const st = await fs.promises.stat(f);
          stamp = `${st.mtimeMs}:${st.size}`;
        } catch {
          continue;
        }
        let got = perFile.get(key);
        if (!got || got.stamp !== stamp || got.wantedKey !== wantedKey) {
          const rel = path.relative(repoDir, f);
          const off = offOf();
          let m: FileMatch | undefined;
          if (off)
            m = await off.matchOff(f, d.name, rel, wantedKey, bySh).catch(() => undefined); // a failed worker: matched here below
          if (!m) {
            let text: string;
            try {
              text = await fs.promises.readFile(f, "utf8");
            } catch {
              continue;
            }
            m = matchFile(text, d.name, rel, bySh);
            await new Promise<void>((r) => setImmediate(r)); // one file's matching at a time: requests answer between two
          }
          perFile.set(key, (got = { stamp, wantedKey, ...m }));
        }
        for (const [sh, keys] of got.shRows) {
          const into = shRows.get(sh) ?? shRows.set(sh, new Set()).get(sh)!;
          for (const k of keys) into.add(k);
        }
        for (const [id, rows] of got.byWords) {
          const m = byWords.get(id) ?? byWords.set(id, new Map()).get(id)!;
          for (const [k, x] of rows) {
            const had = m.get(k);
            if (!had) m.set(k, { row: { ...x.row }, sh: new Set(x.sh) });
            else for (const sh of x.sh) had.sh.add(sh);
          }
        }
        for (const [id, g] of got.req ?? []) {
          const cur = next.get(id);
          if (!cur || (g.onRow && !cur.onRow)) next.set(id, { rows: g.rows.map((r) => ({ ...r })), onRow: g.onRow });
          else if (g.onRow === cur.onRow) for (const r of g.rows) if (!cur.rows.some((x) => x.code === r.code && x.repo === r.repo)) cur.rows.push({ ...r });
        }
      }
    }
    // no row holds its id: the rows quoting its words, only by runs of his on at most two rows anywhere
    for (const [id, rows] of byWords) {
      if (next.get(id)?.rows.length) continue;
      const got = [...rows.values()].filter((x) => [...x.sh].some((sh) => (shRows.get(sh)?.size ?? 0) <= 2)).map((x) => x.row);
      if (got.length) next.set(id, { rows: got, onRow: false });
    }
    const cards = new Map<string, string | undefined>();
    for (const v of next.values())
      for (const r of v.rows) {
        const k = `${r.repo}/${r.code}`;
        if (!cards.has(k)) {
          let named: string | undefined;
          try {
            named = plainTitle(await fs.promises.readFile(path.join(root, r.repo, "docs/cards", `${r.code}.md`), "utf8"), undefined);
          } catch {
            /* no card yet: the row's own title stays */
          }
          cards.set(k, named);
        }
        const named = cards.get(k);
        if (named) r.title = named;
      }
    for (const k of perFile.keys()) if (!seenFiles.has(k)) perFile.delete(k);
    index = new Map([...next].map(([k, v]) => [k, v.rows]));
    at = now();
  };
  const refresh = () => {
    if (scanning || now() - at < ttl) return scanning;
    scanning = scan()
      .catch((e) => console.warn("request rows scan:", String((e as Error)?.message ?? e)))
      .finally(() => {
        scanning = undefined;
      });
    return scanning;
  };
  return {
    /** the rows holding this request id now (from the last scan; starts a fresh scan when it is old). */
    rowsOf(id: string | undefined): RequestRow[] | undefined {
      void refresh();
      if (!id || !at) return undefined;
      return index.get(id) ?? [];
    },
    /** wait for a scan (tests, the requests route). */
    ready: async () => {
      await (refresh() ?? Promise.resolve());
    },
    scannedAt: () => (at ? new Date(at).toISOString() : undefined),
  };
}
export type RequestRows = ReturnType<typeof createRequestRows>;

export type RequestItem = { chat: string; request: string; at: string; words: string; rows: RequestRow[] };

/** his messages in every chat's last view (desk_view_cache: the newest messages of each chat), one per chat and request. */
export function hisMessages(db: DB, sinceMs = 0): { chat: string; request: string; at: string; text: string }[] {
  let rows: { desk_key: string; view: string }[] = [];
  try {
    rows = db.prepare("SELECT desk_key, view FROM desk_view_cache").all() as { desk_key: string; view: string }[];
  } catch {
    return [];
  }
  const seen = new Set<string>();
  const out: { chat: string; request: string; at: string; text: string }[] = [];
  for (const r of rows) {
    let msgs: { id?: string; role?: string; kind?: string; text?: string; at?: string; request?: string }[] = [];
    try {
      msgs = (JSON.parse(r.view) as { messages?: typeof msgs }).messages ?? [];
    } catch {
      continue;
    }
    for (const m of msgs) {
      if (m.role !== "user" || m.kind === "seed") continue;
      const request = m.request ?? requestIdOf(m.id, m.text ?? "");
      const at = Date.parse(m.at ?? "");
      if (!request || !Number.isFinite(at) || at < sinceMs || seen.has(`${r.desk_key}|${request}`)) continue;
      seen.add(`${r.desk_key}|${request}`);
      out.push({ chat: r.desk_key, request, at: new Date(at).toISOString(), text: m.text ?? "" });
    }
  }
  return out;
}

/**
 * his messages in the Team desk's chat copy (`<team repo>/desk/chat/<day>.md`, the console writes it from the chat's thread),
 * so a message older than the chat's cached view still finds the row that quotes it.
 */
export function chatCopyMessages(reposRoot: string | undefined, days = 7, nowMs = Date.now(), teamRepo = process.env.CONSOLE_TEAM_REPO || "team"): Wanted[] {
  if (!reposRoot) return [];
  const out: Wanted[] = [];
  for (let i = 0; i < days; i++) {
    const day = new Date(nowMs - i * 86_400_000).toISOString().slice(0, 10);
    let text: string;
    try {
      text = fs.readFileSync(path.join(reposRoot, teamRepo, "desk", "chat", `${day}.md`), "utf8");
    } catch {
      continue;
    }
    for (const block of text.split(/\n(?=## \d\d:\d\dZ · )/)) {
      const m = /<!-- m:(\S+) -->\n([\s\S]*)$/.exec(block);
      if (!m) continue;
      const words = m[2].trim();
      const id = requestIdOf(m[1], words);
      if (id && words) out.push({ id, words });
    }
  }
  return out;
}

/** his requests since `sinceMs` in every chat's last view, newest last. */
export function requestsIn(db: DB, idx: Pick<RequestRows, "rowsOf">, sinceMs: number): { scannedAt?: string; requests: RequestItem[] } {
  const out = hisMessages(db, sinceMs).map((m) => ({ chat: m.chat, request: m.request, at: m.at, words: m.text.slice(0, 400), rows: idx.rowsOf(m.request) ?? [] }));
  return { requests: out.sort((a, b) => a.at.localeCompare(b.at)) };
}
