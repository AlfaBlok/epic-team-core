import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { parseNote } from "../src/desk/inbox.js";
import { createUrgentAskWatch, plain, topicOf, URGENT_ANSWER_MS, type OwnerState, type UrgentNoteSeen } from "../src/desk/urgentAsk.js";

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
    expect(r.cards[2]).toMatch(/^Urgent\. The answer to your urgent ask: R-1: which train do I take to Northtown\. Mailed 12:10Z/);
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
