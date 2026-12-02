import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { parseNote } from "../src/desk/inbox.js";
import { createUrgentAskWatch, hisWordsOf, plain, topicOf, URGENT_ANSWER_MS, URGENT_QUOTE_MAX, yourWords, type OwnerState, type UrgentNoteSeen } from "../src/desk/urgentAsk.js";
import { askGateProblem } from "../src/inbox/askGate.js";
import { parseAsks } from "../src/inbox/asks.js";
import { askLine } from "../src/inbox/raise.js";
import { sizeProblem } from "../src/inbox/askRepeat.js";

// the owner: "I didn't get anything urgent in my inbox, and I didn't get anything on my WhatsApp". His urgent ask is
// told at once by card and WhatsApp; the desk answers itself when the owner fails or is silent 10 min.

const T0 = Date.parse("2026-11-30T12:00:00Z");
function rig(o: { owner?: OwnerState; note?: Partial<UrgentNoteSeen> } = {}) {
  const db = new Database(":memory:");
  let t = T0;
  const note: UrgentNoteSeen = {
    key: "trips:desk/inbox/2026-11-30-example-urgent-train.md",
    milestoneId: "m-trips",
    team: "the Trips team",
    file: "desk/inbox/2026-11-30-example-urgent-train.md",
    about: "URGENT R-1: which train do I take to Northtown",
    body: "He asked (vn_0a1b2c3d) which train to take. Text: Take RE13 at 14:25 from platform 5 — then the NS Intercity.",
    status: "open",
    at: new Date(T0).toISOString(),
    ...o.note,
  };
  const cards: string[] = [];
  const retired: string[] = [];
  const sent: Array<{ key: string; text: string; test: boolean }> = [];
  const rescues: string[] = [];
  let owner: OwnerState = o.owner ?? { state: "working" };
  const w = createUrgentAskWatch({
    db,
    notes: async () => [note],
    owner: () => owner,
    card: async (_n, q) => (cards.push(q), { code: `TR-A${cards.length}` }),
    retire: async (_n, code) => void retired.push(code),
    whatsapp: async (key, text, test) => (sent.push({ key, text, test }), { ok: true, receipt: `whatsapp:${sent.length}:sent` }),
    rescue: async (n) => (rescues.push(n.key), { run: "run_rescue" }),
    now: () => new Date(t),
  });
  return { w, note, cards, retired, sent, rescues, at: (ms: number) => (t = T0 + ms), setOwner: (s: OwnerState) => (owner = s) };
}

describe("his urgent ask reaches him at once, and the desk answers when its owner cannot", () => {
  it("a new urgent ask: one urgent card and one WhatsApp at once, saying it arrived and who works it", async () => {
    const r = rig();
    await r.w.tick();
    expect(r.cards).toHaveLength(1);
    expect(r.cards[0]).toMatch(/^Urgent\. Your urgent ask reached the Trips team at 12:00 UTC: R-1: which train do I take to Northtown\./);
    expect(r.cards[0]).toContain("— label: urgent —");
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0].text).toContain("Received: R-1: which train");
    // once only
    await r.w.tick();
    expect(r.cards).toHaveLength(1);
    expect(r.sent).toHaveLength(1);
  });

  it("the owner's wake fails (a usage limit): the desk answers itself by card and WhatsApp, says so, and wakes a manager to answer", async () => {
    const r = rig();
    await r.w.tick();
    r.setOwner({ state: "failed", why: "its manager's wake failed: usage limit" });
    r.at(60_000);
    const out = await r.w.tick();
    expect(out.fellBack).toEqual([r.note.key]);
    expect(r.cards[1]).toMatch(/^Urgent\. the Trips team could not answer your urgent ask in time, so the desk answers itself/);
    expect(r.cards[1]).toContain("Why: its manager's wake failed: usage limit.");
    // what the desk has: the answer the note carries, its dashes never splitting the card's fields
    expect(r.cards[1]).toContain("What the desk has now: Take RE13 at 14:25 from platform 5, then the NS Intercity.");
    expect(r.sent[1].text).toContain("could not answer in time");
    expect(r.rescues).toEqual([r.note.key]);
    expect(r.retired).toEqual(["TR-A1"]); // the received card gives way to the desk's answer
  });

  it("an owner that stays silent 10 minutes: the desk answers itself then, not before", async () => {
    const r = rig();
    await r.w.tick();
    r.at(URGENT_ANSWER_MS - 1000);
    expect((await r.w.tick()).fellBack).toEqual([]);
    r.at(URGENT_ANSWER_MS);
    const out = await r.w.tick();
    expect(out.fellBack).toEqual([r.note.key]);
    expect(r.cards[1]).toContain("Why: no answer in 10 minutes.");
  });

  it("the owner's later answer goes as an urgent card and a WhatsApp too, and the earlier cards give way", async () => {
    const r = rig();
    await r.w.tick();
    r.setOwner({ state: "failed", why: "no thread" });
    await r.w.tick();
    r.note.status = "answered";
    r.note.answered = "Mailed 12:10Z: take RE13 14:25 to Northtown";
    const out = await r.w.tick();
    expect(out.answered).toEqual([r.note.key]);
    expect(r.cards[2]).toMatch(/^Urgent\. The answer to your urgent ask: R-1: which train do I take to Northtown\. Your ask: vn_0a1b2c3d\. Mailed 12:10Z/);
    expect(r.sent.map((s) => s.key.split(":").pop())).toEqual(["received", "desk-answer", "answer"]);
    expect(r.retired).toEqual(["TR-A1", "TR-A2"]);
  });

  it("a TEST ask whose owner is made to fail: TEST card and TEST WhatsApp, received and the desk's own answer in the same tick, no one woken", async () => {
    const r = rig({ note: { about: "URGENT TEST: which train", test: true, testFail: true } });
    const out = await r.w.tick();
    expect(out.acked).toEqual([r.note.key]);
    expect(out.fellBack).toEqual([r.note.key]);
    expect(r.cards[0]).toMatch(/^Urgent\. TEST\. Your urgent ask reached/);
    expect(r.cards[1]).toMatch(/^Urgent\. TEST\. the Trips team could not answer/);
    expect(r.cards[1]).toContain("Why: TEST: its owner was made to fail.");
    expect(r.sent.every((s) => s.test)).toBe(true);
    expect(r.rescues).toEqual([]);
  });

  it("an urgent ask first seen long after it arrived (a deploy), or answered in an old note: recorded, nothing sent", async () => {
    const old = rig({ note: { at: new Date(T0 - 3 * 3600_000).toISOString() } });
    expect((await old.w.tick()).seeded).toHaveLength(1);
    expect(old.cards).toEqual([]);
    expect(old.sent).toEqual([]);
    const done = rig({ note: { status: "answered", file: "desk/inbox/2026-10-01-example-old.md" } });
    await done.w.tick();
    expect(done.cards).toEqual([]);
    expect(done.sent).toEqual([]);
  });

  it("an ask answered before the watch first saw it still sends him the answer", async () => {
    const r = rig({ note: { status: "answered", answered: "banana" } });
    const out = await r.w.tick();
    expect(out.seeded).toEqual([]);
    expect(out.answered).toEqual([r.note.key]);
    expect(r.sent.map((s) => s.key)).toEqual([`urgent-ask:${r.note.key}:answer`]);
  });
});

describe("which desk notes are his urgent asks", () => {
  const note = (fm: string, body = "the request") => parseNote("desk/inbox/x.md", `---\nfrom: example\nreply-to: Acme/example\nstatus: open\n${fm}\n---\n${body}`);
  it("`his-ask: yes` on an urgent note, or an urgent note citing his words by id (how the desk handed his train ask)", () => {
    expect(note("about: train now\nurgent: yes\nhis-ask: yes")?.hisAsk).toBe(true);
    expect(note("about: URGENT R-1: please WhatsApp Sam the train answer", "Sam asked (Log/day.md#^e-0a1b2c) …")?.hisAsk).toBe(true);
    expect(note("about: train now\nurgent: yes", "He asked in vn_0a1b2c3d")?.hisAsk).toBe(true);
  });
  it("a fault note between teams, a plain note or an answer is not", () => {
    expect(note("about: URGENT: the relay is down")?.hisAsk).toBeUndefined();
    expect(note("about: train now", "vn_0a1b2c3d")?.hisAsk).toBeUndefined();
    expect(note("about: Re URGENT R-1\nin-reply-to: desk/inbox/a.md", "vn_0a1b2c3d")?.hisAsk).toBeUndefined();
    expect(note("about: x\nurgent: yes\nhis-ask: no", "vn_0a1b2c3d")?.hisAsk).toBeUndefined();
  });
  it("test-fail counts only on a TEST note", () => {
    expect(note("about: URGENT TEST x\nurgent: yes\nhis-ask: yes\ntest: yes\ntest-fail: yes")?.testFail).toBe(true);
    expect(note("about: URGENT x\nurgent: yes\nhis-ask: yes\ntest-fail: yes")?.testFail).toBeUndefined();
  });
});

describe("card words", () => {
  it("topic drops the URGENT, TEST and Re marks; plain text loses command spans and dash splits", () => {
    expect(topicOf("URGENT TEST: which train")).toBe("which train");
    expect(topicOf("Re URGENT R-1: x")).toBe("R-1: x");
    expect(plain("send it with `python3 notify.py reply --row R-1` — then mail")).toBe("send it with, then mail");
  });
});

// the owner, vn_ab06c89c: "I didn't get anything urgent in my inbox ... That's disappointing". On 2 Dec the ask
// gate held both urgent answer cards as "it does not name what of his it answers". Every
// card now quotes his words from the desk note and names where he said them, so the gate lets it through.
describe("every urgent card quotes his words and their source, and passes the ask gate", () => {
  const notes: Array<[string, string]> = [
    [
      "a Log link",
      `---\nfrom: host1\nabout: Train now: Northtown to the hills, how a tourist pays\nreply-to: example/home\nstatus: open\nurgent: yes\nhis-ask: yes\n---\n` +
        `Sam, voice note 2 Dec 10:46Z (memory Log/2026-12-02.md#^e-8a16ff), URGENT, he is at the station now: "as a matter of urgency, I need you to give me a plan for where am I getting the train ticket to. Do I need to get a magnetic card?" Destination: the hills.\n\nSend him on WhatsApp this plan: 1. No card needed, tap your bank card.`,
    ],
    [
      "a call id",
      `---\nfrom: host1\nabout: Town walk now: map links on WhatsApp\nreply-to: example/home\nstatus: open\nurgent: yes\nhis-ask: yes\n---\n` +
        `Sam, call call_e3dcf74d (2 Dec 12:03Z), URGENT, he is at the station now: "WhatsApp me ... with links to the Google Maps on WhatsApp ... Can you ask the team desk to do that?" He wants a two-hour walk.`,
    ],
  ];
  const gate = (q: string) => {
    const a = parseAsks(`## Waiting on\n${askLine("X-A1", { question: q, askedBy: "the Team desk (urgent ask watch)", kind: "decide", about: "x" }, "2026-12-02")}`)[0];
    expect(a).toBeDefined();
    return askGateProblem(a!) ?? sizeProblem(a!);
  };
  for (const [what, text] of notes)
    it(`a note citing his words by ${what}: received, desk answer and answer cards each quote him with the source, and none is held`, async () => {
      const parsed = parseNote("desk/inbox/2026-12-02-host1-x.md", text)!;
      expect(parsed.hisAsk).toBe(true);
      const r = rig({ note: { about: parsed.about, body: parsed.body } });
      await r.w.tick(); // received
      r.setOwner({ state: "failed", why: "its manager's wake failed: usage limit" });
      await r.w.tick(); // the desk answers itself
      r.note.status = "answered";
      r.note.answered = "Take the 14:25 from platform 5, tap your bank card in and out.";
      await r.w.tick(); // the answer
      expect(r.cards).toHaveLength(3);
      const { quote, source } = hisWordsOf(r.note);
      expect(source).toBe(what === "a Log link" ? "Log/2026-12-02.md#^e-8a16ff" : "call_e3dcf74d");
      for (const c of r.cards) {
        expect(c).toContain(`Your words: "${quote}" (${source}).`);
        expect(gate(c)).toBeUndefined();
      }
      // the card as it was before (topic only) is what the gate held on 2 Dec
      expect(gate(r.cards[2].replace(yourWords(r.note), ""))).toMatch(/does not name what of/);
    });

  it("a long quote is cut to fit, and a note with only a source id still names it", () => {
    const long = `"${"I need the plan now ".repeat(30)}"`;
    expect(hisWordsOf({ body: `vn_0a1b2c3d said ${long}` }).quote!.length).toBeLessThanOrEqual(URGENT_QUOTE_MAX);
    expect(yourWords({ body: "He asked in vn_0a1b2c3d which train." })).toBe(" Your ask: vn_0a1b2c3d.");
  });
});

// an answer card was never written (git fetch timed out after 45000 ms)
// and its WhatsApp was dropped by the day's cap: a failed step is tried again until both went.
describe("an urgent answer survives a fetch timeout and a refused WhatsApp", () => {
  function flaky(cardFails: number, waFails: number) {
    const db = new Database(":memory:");
    let t = T0;
    const note: UrgentNoteSeen = {
      key: "house:desk/inbox/2026-11-30-example-het-gooi.md",
      milestoneId: "m-house",
      team: "the House team",
      file: "desk/inbox/2026-11-30-example-het-gooi.md",
      about: "Het Gooi seen and rejected",
      body: 'His voice note (vn_bc087e4b): "I just can tell that this is not for me".',
      status: "answered",
      answered: "Recorded: Het Gooi is out.",
      at: new Date(T0).toISOString(),
    };
    const cards: string[] = [];
    const sent: string[] = [];
    let cardTries = 0;
    let waTries = 0;
    const w = createUrgentAskWatch({
      db,
      notes: async () => [note],
      owner: () => ({ state: "working" }),
      card: async (_n, q) => (++cardTries <= cardFails ? { error: "git fetch origin main failed: git fetch timed out after 45000 ms" } : (cards.push(q), { code: `HD-A${cards.length}` })),
      retire: async () => undefined,
      whatsapp: async (key) => (++waTries <= waFails ? { ok: false, error: "rate_limited: urgent asks a day" } : (sent.push(key), { ok: true, receipt: `whatsapp:${sent.length}:sent` })),
      now: () => new Date(t),
    });
    return { w, db, cards, sent, note, at: (ms: number) => (t = T0 + ms), row: () => db.prepare("SELECT * FROM urgent_asks").get() as Record<string, string | number> };
  }

  it("a card that hit a fetch timeout is written on a later tick, its WhatsApp too, each once", async () => {
    const r = flaky(1, 1);
    await r.w.tick();
    expect(r.row().answer_card).toMatch(/^failed: git fetch/);
    expect(r.row().answer_wa).toMatch(/^failed: rate_limited/);
    r.at(61_000);
    const out = await r.w.tick();
    expect(out.retried).toEqual([r.note.key]);
    expect(r.row().answer_card).toBe("HD-A1");
    expect(r.row().answer_wa).toBe("whatsapp:1:sent");
    expect(r.cards[0]).toContain("The answer to your urgent ask: Het Gooi seen and rejected.");
    expect(r.cards[0]).toContain("Recorded: Het Gooi is out.");
    expect(r.sent).toEqual([`urgent-ask:${r.note.key}:answer`]);
    // both went: nothing more
    r.at(3_600_000);
    expect((await r.w.tick()).retried).toEqual([]);
    expect(r.cards).toHaveLength(1);
    expect(r.sent).toHaveLength(1);
  });

  it("keeps trying with a growing gap while the fetch keeps timing out, and stops after a day", async () => {
    const r = flaky(1000, 0);
    await r.w.tick(); // first try fails
    let tries = 0;
    for (let m = 1; m <= 25 * 60; m++) {
      r.at(m * 60_000);
      tries += (await r.w.tick()).retried.length;
    }
    // gaps of 1, 2, 4, 8, 16, then 30 minutes over 24 h: about 50 tries, not one a minute
    expect(tries).toBeGreaterThan(40);
    expect(tries).toBeLessThan(60);
    expect(r.row().answer_card).toMatch(/^failed/);
    expect(r.sent).toHaveLength(1); // the WhatsApp went at once and is never sent again
  });

  it("an open ask's received card that hit a fetch timeout is written on a later tick", async () => {
    const r = flaky(1, 0);
    r.note.status = "open";
    r.note.answered = undefined;
    await r.w.tick();
    expect(r.row().ack_card).toMatch(/^failed/);
    r.at(61_000);
    await r.w.tick();
    expect(r.row().ack_card).toBe("HD-A1");
    expect(r.cards[0]).toMatch(/^Urgent\. Your urgent ask reached the House team/);
  });
});
