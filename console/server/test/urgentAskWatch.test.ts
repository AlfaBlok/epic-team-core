import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { parseNote } from "../src/desk/inbox.js";
import { closingWords, createUrgentAskWatch, hisWordsOf, judgeAnswer, pageAnswer, plain, topicOf, URGENT_ANSWER_MS, URGENT_WAIT_CHECK_MS, URGENT_QUOTE_MAX, yourWords, type OwnerState, type UrgentNoteSeen } from "../src/desk/urgentAsk.js";
import { askGateProblem } from "../src/inbox/askGate.js";
import { parseAsks } from "../src/inbox/asks.js";
import { askLine } from "../src/inbox/raise.js";
import { answerIsWork, answerWakeMessage } from "../src/inbox/asker.js";
import { URGENT_ANSWER_RE } from "../src/inbox/waiting.js";
import { sizeProblem } from "../src/inbox/askRepeat.js";

// the owner: "I didn't get anything urgent in my inbox, and I didn't get anything on my WhatsApp". His urgent ask is
// told at once by card and WhatsApp; the desk answers itself when the owner fails or is silent 10 min.

const T0 = Date.parse("2026-11-30T12:00:00Z");
function rig(o: { owner?: OwnerState; note?: Partial<UrgentNoteSeen>; live?: Record<string, string>; lines?: Record<string, string> } = {}) {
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
  const fyis: Array<{ about: string; answer: string; why: string }> = [];
  const looked: string[] = [];
  const live: Record<string, string> = o.live ?? {};
  let owner: OwnerState = o.owner ?? { state: "working" };
  const lines: Record<string, string> = o.lines ?? {};
  const w = createUrgentAskWatch({
    db,
    notes: async () => [note],
    owner: () => owner,
    card: async (_n, q) => (cards.push(q), { code: `TR-A${cards.length}` }),
    retire: async (_n, code) => void retired.push(code),
    whatsapp: async (key, text, test) => (sent.push({ key, text, test }), { ok: true, receipt: `whatsapp:${sent.length}:sent` }),
    rescue: async (n) => (rescues.push(n.key), { run: "run_rescue" }),
    fyi: async (_n, about, answer, why) => (fyis.push({ about, answer, why }), { code: `TR-A${cards.length + fyis.length}` }),
    resultOf: async (u) => (looked.push(u), u in live ? { answer: live[u] || undefined, ...(/shop\.example/.test(u) ? { own: false } : {}) } : undefined),
    lineOf: async (_n, code) => lines[code],
    ownerName: "Sam",
    now: () => new Date(t),
  });
  return { w, db, note, cards, retired, sent, rescues, fyis, looked, live, lines, at: (ms: number) => (t = T0 + ms), setOwner: (s: OwnerState) => (owner = s), row: () => db.prepare("SELECT * FROM urgent_asks").get() as Record<string, string | number | null> };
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
    expect(r.cards[2]).toMatch(/^Urgent\. The answer to your urgent ask: R-1: which train do I take to Northtown\. What changed: you had the desk's holding answer; this is the team's answer\. Your ask: vn_0a1b2c3d\. Mailed 12:10Z/);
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
  it("`his-ask: yes` on an urgent note, or a note marked `urgent: yes` citing his words by id", () => {
    expect(note("about: train now\nurgent: yes\nhis-ask: yes")?.hisAsk).toBe(true);
    expect(note("about: train now\nurgent: yes", "He asked in vn_0a1b2c3d")?.hisAsk).toBe(true);
  });
  it("a note whose Urgent is only in its about line is not, even citing his words", () => {
    expect(note("about: URGENT R-1: please WhatsApp Sam the train answer", "Sam asked (Log/day.md#^e-0a1b2c) …")?.hisAsk).toBeUndefined();
  });
  it("a world's daily checks note is not his ask, though it quotes a held ask line citing his words", () => {
    const daily = note("about: Urgent: 2 of your checks need you today\ndaily: checks", "- held ask TR-A2: Why: you asked for it, voice note vn_0a1b2c3d …");
    expect(daily?.urgent).toBe(true); // it still wakes its manager as an urgent note
    expect(daily?.hisAsk).toBeUndefined();
    expect(note("about: Urgent: 2 of your checks\nurgent: yes\nhis-ask: yes\ndaily: checks", "vn_0a1b2c3d")?.hisAsk).toBeUndefined();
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
      for (const c of r.cards) expect(c).toContain(`Your words: "${quote}" (${source}).`);
      // E948-S256: the received and desk-answer cards link the team's page; an answer with no link of its own is held as
      // "nothing to check" (vn_ed394956) until its team adds the link, and passes once it has one
      expect(r.cards[0]).toMatch(/Where the team works on it: https?:\/\/\S+\/milestones\//);
      expect(gate(r.cards[0])).toBeUndefined();
      expect(gate(r.cards[1])).toBeUndefined();
      expect(gate(r.cards[2])).toMatch(/^nothing to check/);
      const linked = r.cards[2].replace("platform 5,", "platform 5 (https://trains.example.com/n),");
      expect(gate(linked)).toBeUndefined();
      // the card as it was before (topic only) was held on 2 Dec as "does not name what of his it answers"; an answer
      // to his urgent ask now answers him by construction, so the gate never holds it (a held answer was dropped as "not his ask")
      expect(gate(linked.replace(yourWords(r.note), ""))).toBeUndefined();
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

// the owner, on an urgent answer card: "I don't see the actual analysis or answer". "The answer to your urgent ask" is raised
// only from a reply that holds the answer or its live result; an answer already sent to him is an FYI line.
describe("an urgent-ask card reaches him only with the answer in it", () => {
  const PAGE = "https://pages.example.com/yield-wow/";
  // the real reply that raised the empty card
  const PLACED = `Placed: example E907-S3, worker running, due today at ${PAGE} : Europe's wealth-tax map with his yearly cost per country, and the smart long-term move in one line.`;

  it('a "worker running" reply raises no answer card and no WhatsApp while its result is not live', async () => {
    const r = rig();
    await r.w.tick(); // received
    r.note.status = "answered";
    r.note.answered = PLACED;
    const out = await r.w.tick();
    expect(out.answered).toEqual([]);
    expect(r.cards).toHaveLength(1); // only the received card
    expect(r.cards.some((c) => /The answer to your urgent ask/.test(c))).toBe(false);
    expect(r.sent.map((s) => s.key.split(":").pop())).toEqual(["received"]);
    expect(r.row().answer_wait).toMatch(/not live yet/);
    expect(r.looked).toEqual([PAGE]);
    // looked at again only after a few minutes, never every tick
    r.at(60_000);
    await r.w.tick();
    expect(r.looked).toHaveLength(1);
  });

  it("a placement with no result link at all raises nothing", async () => {
    const r = rig({ note: { status: "answered", answered: "Placed: example E907-S3, worker running, due today." } });
    const out = await r.w.tick();
    expect(out.answered).toEqual([]);
    expect(r.cards).toEqual([]);
    expect(r.sent).toEqual([]);
  });

  it("a reply that only points at a reply note the console cannot read yet raises nothing (a card once showed that path as the answer)", async () => {
    const r = rig({ note: { status: "answered", answered: "Acme/example:desk/inbox/2026-12-02-example-re-yield-and-wow.md" } });
    expect((await r.w.tick()).answered).toEqual([]);
    expect(r.cards).toEqual([]);
  });

  it("once the result's page is live, the answer card carries the page's own answer and its link, without the 'worker running' words", async () => {
    const r = rig();
    await r.w.tick();
    r.note.status = "answered";
    r.note.answered = PLACED;
    await r.w.tick();
    r.live[PAGE] = "Keep your tax home where your wealth tax is EUR 0, and buy a sea-view flat you can let.";
    r.at(URGENT_WAIT_CHECK_MS);
    const out = await r.w.tick();
    expect(out.answered).toEqual([r.note.key]);
    const card = r.cards[1];
    expect(card).toMatch(/^Urgent\. The answer to your urgent ask: R-1: which train do I take to Northtown\./);
    expect(card).toContain(`The result: ${PAGE}`);
    expect(card).toContain("The answer: Keep your tax home where your wealth tax is EUR 0, and buy a sea-view flat you can let.");
    expect(card).not.toMatch(/worker running|due today/);
    expect(r.sent[1].text).toContain(`The result: ${PAGE}`);
    expect(r.sent[1].text).toContain("The answer: Keep your tax home");
    expect(r.retired).toEqual(["TR-A1"]);
  });

  it("a result page that is live but holds no answer yet: still nothing", async () => {
    const r = rig({ note: { status: "answered", answered: PLACED }, live: { [PAGE]: "" } });
    await r.w.tick();
    expect(r.cards).toEqual([]);
    expect(r.row().answer_wait).toMatch(/holds no answer yet/);
  });

  it("a result page's own answer: the page shell's punchline, else its description, else its first paragraph", () => {
    expect(pageAnswer('<html><body><h1>Yield</h1><p class="ps-punch">Keep Spain as your tax home &amp; buy wow you can let.</p><p>more</p></body></html>')).toBe("Keep Spain as your tax home & buy wow you can let.");
    expect(pageAnswer('<head><meta name="description" content="Three places to own and let, ranked by net yield."></head><body></body>')).toBe("Three places to own and let, ranked by net yield.");
    expect(pageAnswer("<body><p>hi</p><p>The best place to own and let is the first city, at 4.1% net.</p></body>")).toBe("The best place to own and let is the first city, at 4.1% net.");
    expect(pageAnswer("<body><div>loading</div></body>")).toBeUndefined();
  });

  it("a reply that holds the answer and a result link: the card goes at once and shows the link", async () => {
    const r = rig({ note: { status: "answered", answered: `Wealth tax a year: the first country EUR 9.5k, the second 3.5k, the third EUR 0 at your size. Page: ${PAGE}#move` } });
    const out = await r.w.tick();
    expect(out.answered).toEqual([r.note.key]);
    expect(r.cards[0]).toContain(`The result: ${PAGE}#move`);
    expect(r.cards[0]).toContain("the first country EUR 9.5k");
    // an answer is not held on its page; the page is read once after, to remember what it showed him
    expect(r.row().answer_at).toBeTruthy();
  });

  it("an answer already sent to him on WhatsApp or email is still an open card in his inbox with no second WhatsApp", async () => {
    const r = rig();
    await r.w.tick();
    r.note.status = "answered";
    r.note.answered = "Northtown walk now: Google Maps links, already sent to him on WhatsApp and email.";
    const out = await r.w.tick();
    expect(out.answered).toEqual([r.note.key]);
    expect(r.cards).toHaveLength(2);
    expect(r.cards[1]).toMatch(/^Urgent\. The answer to your urgent ask: R-1: which train do I take to Northtown\. What changed: it went to you on WhatsApp or by email; here it is in your inbox too\./);
    expect(r.cards[1]).toContain("Northtown walk now");
    expect(r.fyis).toEqual([]); // never an FYI line, written answered at once
    expect(r.sent.map((s) => s.key.split(":").pop())).toEqual(["received"]);
    expect(r.row().answer_card).toBe("TR-A2");
    expect(r.retired).toEqual(["TR-A1"]);
  });

  it("the FYI line is written answered, by the Delivery Manager, with no open ask and nothing in Waiting on", () => {
    const line = askLine("E907-A40", { question: "The answer to your urgent ask: Northtown walk", about: "The answer to your urgent ask: Northtown walk", askedBy: "the Team desk (urgent ask watch)", answered: { answer: "Google Maps links — sent on WhatsApp", why: "already answered; nothing to decide" } }, "2026-12-02");
    expect(line).toMatch(/^- \[answered E907-A40 2026-12-02 @Delivery-Manager\] The answer to your urgent ask: Northtown walk — answer: Google Maps links - sent on WhatsApp — why: already answered; nothing to decide — rollback: none needed/);
    const [a] = parseAsks(`## Waiting on\n${line}`);
    expect(a.state).toBe("answered");
  });

  it("judges the shapes a team sent", () => {
    expect(judgeAnswer(PLACED).kind).toBe("wait");
    expect(judgeAnswer(PLACED, [{ url: PAGE, answer: "Keep your tax home." }])).toMatchObject({ kind: "answer", links: [PAGE], result: "Keep your tax home." });
    expect(judgeAnswer(PLACED, [{ url: PAGE }]).kind).toBe("wait");
    // done by WhatsApp, one part placed: already sent, an FYI
    expect(judgeAnswer("Done, by WhatsApp to him (whatsapp:3EB00F2892DB65AF65C4A8:sent): (1) the first city goes on the back burner; (3) example E907-S3, worker run_1").kind).toBe("sent");
    expect(judgeAnswer("dropped, already sent to him on WhatsApp and email").kind).toBe("sent");
    expect(judgeAnswer("Take the 14:25 from platform 5.").kind).toBe("answer");
    expect(judgeAnswer(undefined).kind).toBe("wait");
  });
});

// the owner: "why did I have to ask for it specifically". An urgent answer was closed by its team minutes after it was
// raised and linked a plan page before its new round landed; another was flipped to answered with the answer appended.
// Neither ever showed as open.
describe("an urgent answer stays an open card until he answers it, says what changed, and links its own place", () => {
  const PAGE = "https://pages.example.com/take/#answer";
  const PLACED = `Already running as the third round of his plan card, worker running; the answer lands atop ${PAGE} with our one-line plan first.`;

  it("a placement whose page still shows the answer he had waits; once the page changes the card says before and now", async () => {
    const r = rig({ live: { [PAGE]: "Utility A pays you most, EUR 17,947 a year after tax." } });
    await r.w.tick(); // received
    r.note.status = "answered";
    r.note.answered = PLACED;
    expect((await r.w.tick()).answered).toEqual([]);
    expect(r.cards.some((c) => /The answer to your urgent ask/.test(c))).toBe(false);
    expect(r.row().answer_wait).toMatch(/still shows the answer he had/);
    // still the same page five minutes on: still nothing
    r.at(URGENT_WAIT_CHECK_MS);
    expect((await r.w.tick()).answered).toEqual([]);
    // the new round lands on the page
    r.live[PAGE] = "Stay Spanish: a 300k Northtown home, 1.05m in twelve payers, EUR 39,515 a year after tax.";
    r.at(2 * URGENT_WAIT_CHECK_MS);
    expect((await r.w.tick()).answered).toEqual([r.note.key]);
    const card = r.cards[1];
    expect(card).toContain("What changed: before, 'Utility A pays you most, EUR 17,947 a year after tax'; now, 'Stay Spanish: a 300k Northtown home");
    expect(card).toContain(`The result: ${PAGE}`);
    expect(card).toContain("The answer: Stay Spanish");
  });

  it("an answer card a team closed itself comes back as an open card, with what changed and the answer's own link, and no WhatsApp", async () => {
    const r = rig({ note: { status: "answered", answered: "Take RE13 at 14:25 from platform 5." } });
    await r.w.tick();
    expect(r.cards).toHaveLength(1);
    const code = "TR-A1";
    // the team closes it minutes later, as a repeat
    r.lines[code] = `- [answered ${code} 2026-11-30 @Delivery-Manager] Urgent. The answer to your urgent ask: R-1 — label: urgent — answer: dropped, not his ask: it repeats TR-A0; the plan reaches you on your card with ${PAGE} — why: one question reaches you once — rollback: none needed`;
    r.live["https://pages.example.com/take/#answer"] = "Stay Spanish: a 300k Northtown home.";
    r.at(60_000);
    const out = await r.w.tick();
    expect(out.kept).toEqual([r.note.key]);
    expect(r.cards[1]).toMatch(/^Urgent\. The answer to your urgent ask, which the team closed before you saw it: R-1: which train do I take to Northtown\. What changed: new answer, 'Stay Spanish: a 300k Northtown home'\./);
    expect(r.cards[1]).toContain(`The result: ${PAGE}`);
    expect(r.cards[1]).toContain("The team's words on TR-A1: dropped, not his ask");
    expect(r.cards[1]).toContain("— label: urgent —");
    expect(r.sent.map((s) => s.key.split(":").pop())).toEqual(["answer"]); // the first answer's only; none for the kept card
    // once
    r.at(120_000);
    expect((await r.w.tick()).kept).toEqual([]);
    expect(r.cards).toHaveLength(2);
  });

  it("a closed card whose page still shows what he had: the old link is left off, the team's words are kept", async () => {
    const r = rig({ live: { [PAGE]: "Utility A pays you most." } });
    await r.w.tick();
    r.note.status = "answered";
    r.note.answered = `The answer: Utility A pays you most. Page: ${PAGE}`;
    await r.w.tick(); // the answer card TR-A2, showing the page as it reads now
    r.lines["TR-A2"] = `- [answered TR-A2 2026-11-30 @Delivery-Manager] Urgent. The answer to your urgent ask: R-1 — answer: dropped, a repeat; see ${PAGE} — why: one question reaches you once`;
    r.at(60_000);
    expect((await r.w.tick()).kept).toEqual([r.note.key]);
    expect(r.cards[2]).toContain("What changed: the team closed it, and its page still shows what you had");
    expect(r.cards[2]).not.toContain("The result:");
    expect(r.cards[2]).not.toContain(PAGE);
    expect(r.cards[2]).toContain("dropped, a repeat; see the page you had");
  });

  it("the desk's own answer a team flipped to answered with the answer appended comes back with that answer", async () => {
    const r = rig({ owner: { state: "failed", why: "its Delivery Manager is switched off" } });
    await r.w.tick(); // received and the desk's own answer at once
    expect(r.cards).toHaveLength(2);
    r.lines["TR-A2"] =
      "- [answered TR-A2 2026-11-30 @Delivery-Manager · answered by the home Delivery Manager on WhatsApp, its own manager being switched off] Urgent. the Trips team could not answer your urgent ask in time — label: urgent — answer: Take RE13 at 14:25 from platform 5, then the Intercity. https://maps.example.com/route — why: answered on WhatsApp";
    r.at(60_000);
    const out = await r.w.tick();
    expect(out.kept).toEqual([r.note.key]);
    expect(r.cards[2]).toContain("which the team closed before you saw it");
    expect(r.cards[2]).toContain("Take RE13 at 14:25 from platform 5");
    expect(r.cards[2]).toContain("The result: https://maps.example.com/route");
    expect(r.sent.map((s) => s.key.split(":").pop())).toEqual(["received", "desk-answer"]);
  });

  it("his own press closes it for good; the watch's own retire of a received card is not a team closing it", async () => {
    const mine = rig({ note: { status: "answered", answered: "Take RE13 at 14:25." } });
    await mine.w.tick();
    mine.lines["TR-A1"] = "- [answered TR-A1 2026-11-30 @Sam · done 2026-11-30] Urgent. The answer to your urgent ask: R-1 — answer: Got it";
    mine.at(60_000);
    expect((await mine.w.tick()).kept).toEqual([]);
    expect(mine.row().kept_card).toBe("his: TR-A1");
    const own = rig({ owner: { state: "failed", why: "off" } });
    await own.w.tick();
    own.lines["TR-A2"] = "- [answered TR-A2 2026-11-30 @Delivery-Manager] Urgent. the Trips team could not answer — answer: answered in TR-A3 — why: answered in TR-A3";
    own.at(60_000);
    expect((await own.w.tick()).kept).toEqual([]);
  });

  it("a link to another site never reads as what changed: the team's own answer leads", async () => {
    const r = rig({ owner: { state: "failed", why: "off" } });
    await r.w.tick();
    r.lines["TR-A2"] = "- [answered TR-A2 2026-11-30 @Delivery-Manager · answered on WhatsApp] Urgent. x — answer: Buy it in Northtown today. https://shop.example.com/item — why: sent";
    r.live["https://shop.example.com/item"] = "Artikelnummer 996780, in nette staat";
    r.at(60_000);
    // the shop page is another site: resultOf says it is not one of ours
    expect((await r.w.tick()).kept).toEqual([r.note.key]);
    expect(r.cards[2]).toContain("What changed: new answer, 'Buy it in Northtown today'.");
    expect(r.cards[2]).toContain("The result: https://shop.example.com/item");
  });

  it("an answer card is never held by the gate as not his ask or as a repeat of what he decided", () => {
    const q = "Urgent. The answer to your urgent ask, which the team closed before you saw it: R-1. What changed: new answer, 'x'. The result: https://trips.example.com/r1 . The team's words on TR-A1: dropped, you already answered TR-A0 ('Got it')";
    const [a] = parseAsks(`## Waiting on\n- [ask TR-A9: decide @Sam since 2026-12-04] ${q} — label: urgent — about: your train north — options: Got it: nothing more to do | Not enough: say what you still need`);
    expect(askGateProblem(a)).toBeUndefined();
  });

  it("an answer card or a team-closed one is never held as a repeat of the notice he had", () => {
    expect(URGENT_ANSWER_RE.test("Urgent. The answer to your urgent ask: R-1. Your words: ...")).toBe(true);
    expect(URGENT_ANSWER_RE.test("Urgent. TEST. The answer to your urgent ask, which the team closed before you saw it: R-1.")).toBe(true);
    expect(URGENT_ANSWER_RE.test("Urgent. Your urgent ask reached the Trips team at 12:00 UTC")).toBe(false);
  });

  it("reads the closing words of an answered line", () => {
    expect(closingWords("- [answered X-A1 2026-12-04 @Delivery-Manager] Q — answer: dropped, a repeat — why: once — rollback: none")).toBe("dropped, a repeat");
    expect(closingWords("- [answered X-A1 2026-12-04 @Delivery-Manager · answered on WhatsApp] Q — answer: buy it today")).toBe("buy it today; answered on WhatsApp");
    // a done mark (which a spine reader takes as the end of the question) never reaches the card
    expect(closingWords("- [answered X-A1 2026-12-04 @Delivery-Manager · done 2026-12-04 b0bb5661] Q — answer: dropped, a repeat; see the plan · done 2026-12-04")).toBe("dropped, a repeat; see the plan");
  });
});

describe("his own words on any card are work: its owner wakes and reopens or files a ready row", () => {
  it("an answer with his words is work; a bare button or got it is not", () => {
    const opts = ["Got it: nothing more to do", "Not enough: say what you still need"];
    expect(answerIsWork("answer", "Got it: nothing more to do", opts)).toBe(false);
    expect(answerIsWork("answer", "Got it", opts)).toBe(false);
    expect(answerIsWork("answer", "Not enough", opts)).toBe(false);
    expect(answerIsWork("answer", "ok", [])).toBe(false);
    expect(answerIsWork("answer", "I was expecting a URL I can click with the answer in it.", opts)).toBe(true);
    expect(answerIsWork("approve", "yes do it", [])).toBe(false);
  });
  it("the wake tells its owner to set the row back to ready or file one, never close or fold it", () => {
    const m = answerWakeMessage({ item: { code: "E907-A3", row: "E907-S3", path: "EPIC.md" }, answer: "I was expecting a URL", repo: "example", work: true });
    expect(m).toContain("set the ask's row E907-S3 back to ready with his words in it");
    expect(m).toContain("never close it done or fold it into a row already in review");
    expect(answerWakeMessage({ item: { code: "E907-A3", path: "EPIC.md" }, answer: "x", work: true })).toContain("file a ready row in this spine quoting his words");
    expect(answerWakeMessage({ item: { code: "E907-A3", row: "E907-S3" }, answer: "Got it" })).toContain("Then act on the answer per the ask's row E907-S3.");
  });
});
