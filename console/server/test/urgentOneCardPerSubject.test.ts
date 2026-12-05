import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { createUrgentAskWatch, sameSubjectByRule, supersededWhy, type UrgentNoteSeen } from "../src/desk/urgentAsk.js";
import { replacementIn } from "../src/inbox/spineWrite.js";
import { askGateProblem } from "../src/inbox/askGate.js";
import { aboutOf } from "../src/inbox/about.js";

/**
 * (the owner 5 Dec: "duplicate cards waiting on decision from me with no text at all. Many like these"):
 * his plan for tonight's bed changed several times, and each change raised its own urgent answer card, all open. A newer
 * answer card on the same subject closes the older one as superseded by it.
 */
const T0 = Date.parse("2026-12-05T14:00:00Z");
function note(file: string, about: string, at: number, extra: Partial<UrgentNoteSeen> = {}): UrgentNoteSeen {
  return { key: `trips:${file}`, milestoneId: "m-trips", team: "the Trips team", file, about, body: `He asked (vn_0a1b2c3d). Text: see the page.`, status: "open", at: new Date(at).toISOString(), ...extra };
}
function rig(notes: UrgentNoteSeen[], same: Record<string, "same" | "different"> = {}) {
  const db = new Database(":memory:");
  let t = T0;
  let n = 0;
  const lines: Record<string, string> = {};
  const retired: Array<{ code: string; why: string }> = [];
  const w = createUrgentAskWatch({
    db,
    notes: async () => notes,
    owner: () => ({ state: "working" }),
    card: async (_n, q) => {
      const code = `TR-A${++n}`;
      lines[code] = `- [ask ${code}: decide @Sam since 2026-12-05] ${q}`;
      return { code };
    },
    retire: async (_n, code, why) => {
      retired.push({ code, why });
      const by = replacementIn(why);
      lines[code] = by ? `- [superseded ${code} 2026-12-05 by ${by}] …` : `- [answered ${code} 2026-12-05 @Delivery-Manager] ${why}`;
      return { status: "written" };
    },
    whatsapp: async () => ({ ok: true, receipt: "whatsapp:x:sent" }),
    lineOf: async (_n, code) => lines[code],
    sameSubject: (a, b) => same[`${a} | ${b}`] ?? same[`${b} | ${a}`],
    ownerName: "Sam",
    now: () => new Date(t),
  });
  const openCodes = () => Object.entries(lines).filter(([, l]) => /^- \[ask /.test(l)).map(([c]) => c);
  return { w, db, lines, retired, openCodes, at: (ms: number) => (t = T0 + ms) };
}

describe("one urgent answer card per subject", () => {
  it("two answers on one subject (the same ticket) end as one open card: the newest", async () => {
    const a = note("desk/inbox/2026-12-05-tonight-bed.md", "URGENT: Tonight's bed: Treviso or Mestre (TR-S170)", T0);
    const b = note("desk/inbox/2026-12-05-tonight-booked.md", "URGENT: He booked Chiara Lodge in Mestre: tonight's route (TR-S170)", T0 + 30 * 60_000);
    const notes = [a];
    const r = rig(notes);
    await r.w.tick(); // a: received
    a.status = "answered";
    a.answered = "Book the B&B in Treviso centre, 3 beds live now";
    r.at(5 * 60_000);
    await r.w.tick(); // a: its answer card
    expect(r.openCodes()).toEqual(["TR-A2"]);
    r.at(30 * 60_000);
    notes.push(b);
    await r.w.tick(); // b: received (a received notice never closes an answer)
    expect(r.openCodes()).toEqual(["TR-A2", "TR-A3"]);
    b.status = "answered";
    b.answered = "Take the 19:52 bus from Treviso airport to Mestre, Via Podgora 28";
    r.at(40 * 60_000);
    const out = await r.w.tick(); // b: its answer card, and a's answer card gives way to it
    expect(r.openCodes()).toEqual(["TR-A4"]);
    expect(r.lines["TR-A2"]).toMatch(/^- \[superseded TR-A2 2026-12-05 by TR-A4\]/);
    expect(out.superseded).toEqual([a.key]);
    expect(r.retired.at(-1)).toEqual({ code: "TR-A2", why: supersededWhy("TR-A4") });
    // once only, and the newest stays
    r.at(45 * 60_000);
    expect((await r.w.tick()).superseded).toEqual([]);
    expect(r.openCodes()).toEqual(["TR-A4"]);
  });

  it("the same subject in other words: the meaning judge's sure call closes the older; a different subject stays", async () => {
    const a = note("desk/inbox/2026-12-05-a.md", "URGENT: Tonight's bed: Treviso, Mestre or Venice, live prices now", T0, { status: "answered", answered: "Treviso centre, 3 beds" });
    const b = note("desk/inbox/2026-12-05-b.md", "URGENT: Change for tonight: bed in Mestre, not Treviso", T0 + 60_000, { status: "answered", answered: "Mestre, Chiara Lodge" });
    const c = note("desk/inbox/2026-12-05-c.md", "URGENT: Another listing he sent: a stone barn in Asturias", T0 + 120_000, { status: "answered", answered: "Worth a look, 41,900" });
    const r = rig([a, b, c], {
      "Tonight's bed: Treviso, Mestre or Venice, live prices now | Change for tonight: bed in Mestre, not Treviso": "same",
    });
    r.at(3 * 60_000);
    await r.w.tick();
    expect(r.openCodes().sort()).toEqual(["TR-A2", "TR-A3"]);
    expect(r.lines["TR-A1"]).toMatch(/superseded TR-A1 .* by TR-A2/);
  });

  it("a card he already answered, or another team's card, is never touched", async () => {
    const a = note("desk/inbox/2026-12-05-a.md", "URGENT: Tonight's bed (TR-S1)", T0, { status: "answered", answered: "Treviso" });
    const b = note("desk/inbox/2026-12-05-b.md", "URGENT: Tonight's bed again (TR-S1)", T0 + 60_000, { status: "answered", answered: "Mestre", milestoneId: "m-other" });
    const r = rig([a, b]);
    r.at(3 * 60_000);
    await r.w.tick();
    expect(r.openCodes().sort()).toEqual(["TR-A1", "TR-A2"]);
  });

  it("the rule: the same desk note or a ticket both name", () => {
    expect(sameSubjectByRule({ file: "x.md", about: "a" }, { file: "x.md", about: "b" })).toBe(true);
    expect(sameSubjectByRule({ file: "x.md", about: "Tonight (TR-S170)" }, { file: "y.md", about: "Sunday trains, TR-S170" })).toBe(true);
    expect(sameSubjectByRule({ file: "x.md", about: "Tonight (TR-S170)" }, { file: "y.md", about: "Land (TR-S189)" })).toBe(false);
  });
  it("an urgent answer that quotes the team's words about a key box still reaches him", () => {
    const q =
      "Urgent. The answer to your urgent ask: He booked a lodge in Mestre: tonight's route (TR-S170). What changed: you had the notice that it arrived; this is the answer. Ask: is someone there to let you in, or is there a self check-in or key box code; which door or bell. The lodge: https://lodge.example.com/mestre .";
    expect(askGateProblem({ ask: "decide", question: q, about: "a lodge in Mestre: tonight's route", options: ["Got it: nothing more to do", "Not enough: say what you still need"], since: "2026-12-05" })).toBeUndefined();
  });
  it("its About line says it is about his urgent ask, never 'The answer to your urgent ask'", () => {
    const q = "Urgent. The answer to your urgent ask, which the team closed before you saw it: Another listing he sent: a cliff-top estate on the coast of a long country. What changed: x.";
    expect(aboutOf({ question: q, about: "Another listing he sent: a cliff-top estate on the coast of a long country" })?.about).toBe("your urgent ask");
  });
});
