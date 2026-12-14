import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb, type DB } from "../src/db.js";
import { createStore } from "../src/store.js";
import type { T3Client, T3MessagePage, T3ThreadMessage } from "../src/t3/client.js";
import type { Dispatcher } from "../src/t3/dispatcher.js";
import { createDesk, migrateDesk } from "../src/desk/desk.js";
import type { DeskMessage } from "../src/desk/session.js";
import type { RequestRow } from "../src/desk/requests.js";
import { consoleLine, requestIdOf } from "../src/desk/requests.js";
import { UNPLACED_AFTER_REPLY_MS, UNPLACED_HEAD, passesPartsOf, unplacedIn, unplacedText } from "../src/desk/unplaced.js";

// E906-S290: on 29 Nov 4 asks lost 556 min between his words and a ready row. His call call_edd801b7 (05:07Z, 40 min): the desk
// wrote one part "added to E984-S92", a row in his review since 05:42Z, and the Delivery Manager filed E984-S93 at 09:59Z
// (295 min). His typed line at 00:08Z ("what is my user in socialapp????"): the desk said a card would come and filed no
// row (41 min). The console now brings each such request back to the desk in its own pass.

const T0 = Date.parse("2026-12-01T05:48:00Z");
const min = 60_000;
const msg = (id: string, role: DeskMessage["role"], text: string, at: number, extra: Partial<DeskMessage> = {}): DeskMessage => ({
  id,
  role,
  kind: "message",
  text,
  status: "completed",
  at: new Date(at).toISOString(),
  ...extra,
});
const CALL = "📞 Call with the desk · 2026-12-01 05:07Z · 40 min 15 s · call_edd801b7\nEvery word of this call, for you to place: …\nSam: you are going too fast, you are jumping into a speech";
const row = (code: string, status?: string): RequestRow => ({ code, repo: "home_repo", path: "docs/spines/x.md", ...(status ? { status } : {}) });

describe("E906-S290 which of his requests the desk left unplaced", () => {
  const thread = [
    msg("u1", "user", CALL, T0, { request: "call_edd801b7" }),
    msg("a1", "assistant", "Your 40-minute call is placed … The call voice rushed → added to E984-S92.", T0 + 1 * min),
    msg("u2", "user", "what is my user in socialapp???? how do i log in to keep work I had started?", T0 + 2 * min, { request: "ch_9e4cc926" }),
    msg("a2", "assistant", "The EpicTeam Delivery Manager is sending one card to your inbox within the hour.", T0 + 3 * min),
    msg("u3", "user", "🎙 Voice note (Chat), 05:52Z · vn_c3c3c2e5\nToo many ElevenLabs agents, delete the empty ones", T0 + 4 * min, { request: "vn_c3c3c2e5" }),
    msg("a3", "assistant", "→ new ready row E984-S94.", T0 + 5 * min),
  ];
  const rows: Record<string, RequestRow[]> = {
    call_edd801b7: [row("E984-S92", "review")],
    ch_9e4cc926: [],
    vn_c3c3c2e5: [row("E984-S94", "ready")],
  };
  const rowsOf = (id: string) => rows[id];

  it("a request only on a row in his review, and one on no row, come back; one on a ready row does not", () => {
    const got = unplacedIn(thread, rowsOf, T0 + 10 * min, () => false);
    expect(got.map((u) => u.request)).toEqual(["call_edd801b7", "ch_9e4cc926"]);
    expect(got[0].rows.map((r) => r.code)).toEqual(["E984-S92"]);
  });

  it("waits until the desk's reply is 5 min old (its Adds commit, the index rescans)", () => {
    expect(unplacedIn(thread, rowsOf, T0 + 1 * min + UNPLACED_AFTER_REPLY_MS - 1, () => false)).toEqual([]);
    expect(unplacedIn(thread, rowsOf, T0 + 1 * min + UNPLACED_AFTER_REPLY_MS, () => false).map((u) => u.request)).toEqual(["call_edd801b7"]);
  });

  it("nothing while the desk has not answered, nothing judged before the index scanned, each request once", () => {
    expect(unplacedIn(thread.slice(0, 1), rowsOf, T0 + 30 * min, () => false)).toEqual([]);
    expect(unplacedIn(thread, () => undefined, T0 + 30 * min, () => false)).toEqual([]);
    expect(unplacedIn(thread, rowsOf, T0 + 30 * min, (id) => id === "call_edd801b7").map((u) => u.request)).toEqual(["ch_9e4cc926"]);
  });

  it("a ready follow-up next to the review row, a draft he asked for, or a row of unknown status counts as placed", () => {
    for (const r of [[row("E984-S92", "review"), row("E984-S93", "ready")], [row("E909-S1", "draft")], [row("E909-S2")], [row("E909-S3", "in progress")]])
      expect(unplacedIn(thread.slice(0, 2), () => r, T0 + 30 * min, () => false)).toEqual([]);
    for (const st of ["done", "review", "folded", "superseded", "parked", "closed", "approved"])
      expect(unplacedIn(thread.slice(0, 2), () => [row("E909-S4", st)], T0 + 30 * min, () => false)).toHaveLength(1);
  });

  it("leaves out console lines, his card and Mac-ticket answers, requests older than 3 h and those before the release", () => {
    const at = T0 + 4 * 60 * min;
    expect(unplacedIn(thread, rowsOf, at, () => false)).toEqual([]);
    const card = [msg("u", "user", "Feedback on card E907-A26: no, do it again", T0, { request: "ch_00000001" }), msg("a", "assistant", "ok", T0 + min)];
    expect(unplacedIn(card, () => [], T0 + 10 * min, () => false)).toEqual([]);
    const mac = [msg("u", "user", "✅ Answered q_b09832cb1fc0 on Laptop ticket E14-M3: One root", T0, { request: "ch_00000004" }), msg("a", "assistant", "ok", T0 + min)];
    expect(unplacedIn(mac, () => [], T0 + 10 * min, () => false)).toEqual([]);
    const cons = [msg("u", "user", "[delivered] x", T0, { request: "ch_00000002", from: "console" }), msg("a", "assistant", "ok", T0 + min)];
    expect(unplacedIn(cons, () => [], T0 + 10 * min, () => false)).toEqual([]);
    const old = [msg("u", "user", "an old ask", Date.parse("2026-11-29T05:00:00Z"), { request: "ch_00000003" }), msg("a", "assistant", "ok", Date.parse("2026-11-29T05:01:00Z"))];
    expect(unplacedIn(old, () => [], Date.parse("2026-11-29T05:30:00Z"), () => false)).toEqual([]);
  });

  it("the line names the request, where it sits and what to do, and is a console line, never his request", () => {
    const [u] = unplacedIn(thread, rowsOf, T0 + 10 * min, () => false);
    const t = unplacedText(u, "Sam");
    expect(t.startsWith(`${UNPLACED_HEAD} Sam's request call_edd801b7 (05:48Z) is only on E984-S92 (review)`)).toBe(true);
    expect(t).toContain("follow-up of <that row>");
    expect(t).toContain("request call_edd801b7");
    expect(t).toContain("you are going too fast");
    expect(t).not.toContain("📞 Call with the desk");
    expect(consoleLine(t)).toBe(true);
    expect(requestIdOf("message:mcp:client:x:thread-send:desk-send-unplaced-call_edd801b7", t)).toBeUndefined();
  });
});

// ---- the desk's tick sends it, once, while the desk is idle ----
class FakeT3 implements T3Client {
  sent: { message: string; clientRequestId?: string }[] = [];
  threads = new Map<string, T3ThreadMessage[]>();
  status = "completed";
  private pos = 0;
  push(threadId: string, role: "user" | "assistant", text: string, itemId: string, at: number) {
    this.threads.get(threadId)!.push({ itemId, position: ++this.pos, role, text, status: "completed", truncated: false, updatedAt: new Date(at).toISOString() });
  }
  async listProjects() {
    return [{ id: "p", title: "home_repo", workspaceRoot: "/srv/home_repo", repositoryIdentity: { displayName: "acme/home_repo" } }];
  }
  async listScheduledTasks() {
    return [];
  }
  async updateScheduledTask() {
    return undefined;
  }
  async deleteScheduledTask() {}
  async runScheduledTaskNow() {}
  async launchThread(input: { message?: string }) {
    this.threads.set("desk1", []);
    if (input.message) this.push("desk1", "user", input.message, "seed", T0 - 60 * min);
    return { threadId: "desk1" };
  }
  async sendToThread(threadId: string, message: string, clientRequestId?: string) {
    this.sent.push({ message, clientRequestId });
    this.push(threadId, "user", message, `message:mcp:client:x:thread-send:${clientRequestId}`, T0);
  }
  async readThreadStatus() {
    return { status: this.status, raw: {} };
  }
  async readThreadMessages(threadId: string): Promise<T3MessagePage> {
    const messages = this.threads.get(threadId) ?? [];
    return { messages, nextPosition: messages.at(-1)?.position ?? null, hasMore: false, archived: false };
  }
}

let dir: string;
let db: DB;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "e6s290-"));
  db = openDb(path.join(dir, "console.db"));
  migrateDesk(db);
});
afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("E906-S290 the desk's tick brings an unplaced request back in the same pass", () => {
  it("the call left on a review row goes back to the desk as one [unplaced] line, once; placed on a ready row, nothing", async () => {
    const t3 = new FakeT3();
    let t = T0 + 2 * min;
    const rows: Record<string, RequestRow[]> = { call_edd801b7: [row("E984-S92", "review")] };
    const dispatcher = { pick: async () => ({ seat: "seat2", providerInstanceId: "claudeAgent_seat2" }), done: async () => undefined } as unknown as Dispatcher;
    let pulls = 0;
    const freshen = async () => void pulls++;
    const desk = createDesk({ db, store: createStore(db), t3, dispatcher, publicUrl: "http://127.0.0.1:1", reposRoot: dir, sendWaitMs: 5, now: () => t, freshen, requestRows: { rowsOf: (id?: string) => (id ? rows[id] : undefined), ready: async () => undefined, scannedAt: () => undefined } });
    await desk.view();
    t3.push("desk1", "user", CALL, "message:mcp:client:x:thread-send:voice-transcript-whole-call_edd801b7", T0);
    t3.push("desk1", "assistant", "Your call is placed. The call voice rushed → added to E984-S92.", "a1", T0 + min);
    await desk.view(); // the view kept in desk_view_cache
    expect(await desk.bringBackUnplaced()).toBe(0); // the reply is 1 min old
    t = T0 + 7 * min;
    expect(await desk.bringBackUnplaced()).toBe(0); // first sight: the checkouts are pulled, looked at again in 3 min
    expect(pulls).toBe(1);
    t = T0 + 8 * min;
    expect(await desk.bringBackUnplaced()).toBe(0);
    expect(pulls).toBe(1);
    t = T0 + 10 * min;
    t3.status = "running";
    expect(await desk.bringBackUnplaced()).toBe(1); // still unplaced after the pull: held while the desk works
    expect(t3.sent).toHaveLength(0);
    t3.status = "completed";
    await desk.flushOutbox();
    expect(t3.sent).toHaveLength(1);
    expect(t3.sent[0].clientRequestId).toBe("desk-send-unplaced-call_edd801b7");
    expect(t3.sent[0].message).toMatch(/^\[unplaced\] .*call_edd801b7 .* only on E984-S92 \(review\)/);
    t = T0 + 20 * min;
    expect(await desk.bringBackUnplaced()).toBe(0); // once per request
    rows.call_edd801b7 = [row("E984-S92", "review"), row("E984-S93", "ready")];
    expect(await desk.bringBackUnplaced()).toBe(0);
  });

  it("a row the desk pushed from its own clone shows after the pull: nothing is sent", async () => {
    const t3 = new FakeT3();
    let t = T0 + 2 * min;
    const rows: Record<string, RequestRow[]> = { ch_9e4cc926: [] };
    const dispatcher = { pick: async () => ({ seat: "seat2", providerInstanceId: "claudeAgent_seat2" }), done: async () => undefined } as unknown as Dispatcher;
    const freshen = async () => void (rows.ch_9e4cc926 = [row("E988-S121", "ready")]);
    const desk = createDesk({ db, store: createStore(db), t3, dispatcher, publicUrl: "http://127.0.0.1:1", reposRoot: dir, sendWaitMs: 5, now: () => t, freshen, requestRows: { rowsOf: (id?: string) => (id ? rows[id] : undefined), ready: async () => undefined, scannedAt: () => undefined } });
    await desk.view();
    t3.push("desk1", "user", "what is my user in socialapp????", "message:mcp:client:x:thread-send:chat-9e4cc926-1111-2222-3333-444455556666", T0);
    t3.push("desk1", "assistant", "Filed as E988-S121.", "a1", T0 + min);
    await desk.view();
    t = T0 + 7 * min;
    expect(await desk.bringBackUnplaced()).toBe(0);
    t = T0 + 10 * min;
    expect(await desk.bringBackUnplaced()).toBe(0);
    await desk.flushOutbox();
    expect(t3.sent).toHaveLength(0);
  });
});

describe("E906-S290 a call's part left on a review row is brought back even when its other parts are on ready rows", () => {
  const SPINE = (s92: string) =>
    [
      "# E84 calls",
      "",
      "## Issue Ledger",
      "",
      "| ID | Owner | Assignment | Title | Status | Blocked by | PR | Branch | Evidence | Updated | Next action |",
      "|---|---|---|---|---|---|---|---|---|---|---|",
      `| E984-S92 | Ticket worker | run_1 | Calls keep his language: his words "you are going too fast you are jumping into a speech" | ${s92} | none | none | main | x | 2026-12-01 | x |`,
      '| E940-S135 | Ticket worker | unassigned | Lock about twelve objectives (request call_edd801b7): "I should just have a single objective for each of these products" | ready | none | none | main | x | 2026-12-01 | x |',
      "",
    ].join("\n");
  const PASSES = {
    note: "call_edd801b7",
    asks: [
      { id: "a1", quote: "you are going too fast you are jumping into a speech", ask: "slow down" },
      { id: "a2", quote: "I should just have a single objective for each of these products", ask: "one objective per product" },
    ],
    ideas: [
      { id: "i1", title: "calls rush", asks: ["a1"], home: { kind: "row", ref: "E984-S92", repo: "home_repo" } },
      { id: "i2", title: "objectives", asks: ["a2"], home: { kind: "new", repo: "home_repo", searched: "objectives" } },
    ],
  };
  const fixture = (s92: string) => {
    const root = path.join(dir, "repos");
    fs.mkdirSync(path.join(root, "home_repo", "docs", "spines"), { recursive: true });
    fs.mkdirSync(path.join(root, "home_repo", "scripts"), { recursive: true });
    fs.mkdirSync(path.join(root, "team", "desk", "voice-passes"), { recursive: true });
    fs.copyFileSync(path.resolve(__dirname, "../../../../scripts/voice_passes.py"), path.join(root, "home_repo", "scripts", "voice_passes.py"));
    // it reads the objectives and key results through scripts/objectives_store.py
    fs.copyFileSync(path.resolve(__dirname, "../../../../scripts/objectives_store.py"), path.join(root, "home_repo", "scripts", "objectives_store.py"));
    fs.writeFileSync(path.join(root, "home_repo", "docs", "spines", "e84.md"), SPINE(s92));
    fs.writeFileSync(path.join(root, "team", "desk", "voice-passes", "2026-12-01-call_edd801b7.json"), JSON.stringify(PASSES));
    return root;
  };

  it("voice_passes.py placed names the part on the review row; once on an open row, every part is placed", async () => {
    const root = fixture("review");
    const partsOf = passesPartsOf({ reposRoot: () => root, homeRepo: "home_repo" });
    const parts = await partsOf("call_edd801b7");
    expect(parts).toHaveLength(1);
    expect(parts![0]).toMatch(/idea i1.*E984-S92 is review: no worker picks it up/);
    fs.writeFileSync(path.join(root, "home_repo", "docs", "spines", "e84.md"), SPINE("ready"));
    expect(await partsOf("call_edd801b7")).toEqual([]);
    expect(await partsOf("ch_9e4cc926")).toBeUndefined(); // a typed line has no passes file
    expect(await partsOf("call_00000000")).toBeUndefined();
  }, 60_000);

  it("the desk gets one [unplaced] line listing that part", async () => {
    const t3 = new FakeT3();
    let t = T0 + 2 * min;
    const root = fixture("review");
    const dispatcher = { pick: async () => ({ seat: "seat2", providerInstanceId: "claudeAgent_seat2" }), done: async () => undefined } as unknown as Dispatcher;
    const rows: Record<string, RequestRow[]> = { call_edd801b7: [row("E940-S135", "ready")] };
    const desk = createDesk({ db, store: createStore(db), t3, dispatcher, publicUrl: "http://127.0.0.1:1", reposRoot: dir, sendWaitMs: 5, now: () => t, freshen: async () => undefined, partsOf: passesPartsOf({ reposRoot: () => root, homeRepo: "home_repo" }), requestRows: { rowsOf: (id?: string) => (id ? rows[id] : undefined), ready: async () => undefined, scannedAt: () => undefined } });
    await desk.view();
    t3.push("desk1", "user", CALL, "message:mcp:client:x:thread-send:voice-transcript-whole-call_edd801b7", T0);
    t3.push("desk1", "assistant", "Placed: lock objectives → E940-S135; the call voice rushed → added to E984-S92.", "a1", T0 + min);
    await desk.view();
    t = T0 + 7 * min;
    expect(await desk.bringBackUnplaced()).toBe(0);
    t = T0 + 10 * min;
    expect(await desk.bringBackUnplaced()).toBe(1);
    await desk.flushOutbox();
    expect(t3.sent).toHaveLength(1);
    expect(t3.sent[0].message).toMatch(/^\[unplaced\] .*call_edd801b7 .* placed only in part: 1 part/);
    expect(t3.sent[0].message).toContain("- idea i1 calls rush: E984-S92 is review");
  }, 60_000);
});

describe("the desk's tick hands every placed request to the Librarian", () => {
  it("his line placed on a ready row gets one ruling; one only on a review row waits until the desk places it", async () => {
    const t3 = new FakeT3();
    let t = T0 + 2 * min;
    const rows: Record<string, RequestRow[]> = { ch_9e4cc926: [row("E988-S121", "ready")], vn_c3c3c2e5: [row("E984-S92", "review")] };
    const handed: string[] = [];
    const ruled = new Set<string>();
    const toLibrarian = (req: { request: string }, rs: RequestRow[]) => {
      handed.push(`${req.request}>${rs.map((r) => r.code).join(",")}`);
      ruled.add(req.request);
      return true;
    };
    const dispatcher = { pick: async () => ({ seat: "seat2", providerInstanceId: "claudeAgent_seat2" }), done: async () => undefined } as unknown as Dispatcher;
    const desk = createDesk({ db, store: createStore(db), t3, dispatcher, publicUrl: "http://127.0.0.1:1", reposRoot: dir, sendWaitMs: 5, now: () => t, freshen: async () => undefined, toLibrarian, requestRows: { rowsOf: (id?: string) => (id ? rows[id] : undefined), ready: async () => undefined, scannedAt: () => undefined } });
    await desk.view();
    t3.push("desk1", "user", "what is my user in socialapp????", "message:mcp:client:x:thread-send:chat-9e4cc926-1111-2222-3333-444455556666", T0);
    t3.push("desk1", "assistant", "Filed as E988-S121.", "a1", T0 + min);
    t3.push("desk1", "user", "🎙 Voice note (Chat), 05:52Z · vn_c3c3c2e5\nToo many ElevenLabs agents", "message:mcp:client:x:thread-send:voice-note-vn_c3c3c2e5", T0 + 2 * min);
    t3.push("desk1", "assistant", "Added to E984-S92.", "a2", T0 + 3 * min);
    await desk.view();
    await desk.bringBackUnplaced(); // the replies are under 5 min old: nothing yet
    expect(handed).toEqual([]);
    t = T0 + 9 * min;
    await desk.bringBackUnplaced();
    expect(handed).toEqual(["ch_9e4cc926>E988-S121"]);
    rows.vn_c3c3c2e5 = [row("E984-S92", "review"), row("E984-S93", "ready")];
    t = T0 + 12 * min;
    await desk.bringBackUnplaced();
    expect(handed).toEqual(["ch_9e4cc926>E988-S121", "vn_c3c3c2e5>E984-S92,E984-S93"]); // each once
    expect([...ruled].sort()).toEqual(["ch_9e4cc926", "vn_c3c3c2e5"]);
  });
});
