import { describe, expect, it } from "vitest";
import { parseAsks, flatFieldsApart } from "../src/inbox/asks.js";
import { askItemId, askLegacyId } from "../src/inbox/waiting.js";
import { askLine } from "../src/inbox/raise.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { asksFor } from "../src/inbox/asks.js";

/**
 * E948-S255: the 4 Dec urgent-ask lines wrote ` — label: urgent - about: …` (a plain dash before `about:`), so the card's
 * body ended "… — label: urgent - about: He booked Chiara Lodge …". A " - " or " – " before one of the line's own field
 * keys is a field separator now; a dash in his words stays. Both lines below are his real ones, copied from the spines (names and hosts made neutral).
 */
const HD_A118 = "- [ask T9-A118: decide @Sam since 2026-12-05] Urgent. The answer to your urgent ask: He booked Chiara Lodge, Via Podgora 28, Mestre: tonight's route from Treviso airport (T9-S170). What changed: you had the notice that it arrived; this is the answer. The result: http://host1.example.com:9204/slovenia/#tonight-mestre . Live: http://host1.example.com:9204/slovenia/#tonight-mestre FIRST, before you board: message Chiara Lodge yourself. Its check-in ends at 20:00 and you reach the door about 20:40. A guest review says late check-in is a paid extra. Ask: is someone there to let you in, or is there a self check-in or key box code; is there a late fee; which door or bell. Booking.com app, phone +39 041 929348, or info@example.com. A ready message is on the page. Google lists an airport shuttle: ask its price in the same message if you want it. Route: ATVO bus 351 from the airport 20:00, at Mestre FS (railway station stop, Viale Stazione) 20:30, EUR 12. Then walk 480 m, 7 min: Via Piave, Via Col di… — label: urgent - about: He booked Chiara Lodge, Via Podgora 28, Mestre: tonight's route from Treviso airport (T9-S170) — options: Got it: nothing more to do | Not enough: say what you still need — context: his urgent ask answered, desk note desk/inbox/2026-12-05-host1-booked-chiara-lodge-mestre.md — context: raised by the Team desk (urgent ask watch) through the console API; the console wrote this line — about: The answer to your urgent ask";
const E0_A12 = "- [ask T9-A12: approve @Sam since 2026-12-03] Your words, 3 Dec: \"where are we with getting used phone in NL? waiting for recommendations for a while now\". You decide: which used OnePlus 15 do we contact the seller for, to pick up today near Amsterdam? OnePlus 15 used, pick-up today near Amsterdam/Haarlem. I opened every link live at 12:15 UTC.  1. Best value: Used Products Amsterdam (shop), €819.99, 16/512 in good condition, 6 months warranty. Walk in at Prins Hendrikkade 176, 5 min from Centraal, cash or card. Phone/WhatsApp 020 616 6169. https://www.marktplaats.nl/m2462988106  2. Private seller in Alphen a/d Rijn (30 km), 512GB \"as new\" with box, bids from €800. Listed yesterday. https://www.marktplaats.nl/m2472779931  3. Private seller in Almere (19 km), 16/512, no damage, more than 1 year warranty, full box. Wants bids, prefers to sell it as a set with a Watch 2, buds and Pad Go. Listed today. https://www.marktplaats.nl/m2471737553  4. Private seller in Amsterdam, €970 for 16/512 plus OnePlus Watch 3 and a case. Small mark on the top edge, battery at 100%. https://www.marktplaats.nl/m2468407618  Cheaper, but these are China versions with no eSIM: - Amstelveen, €750, 16/512, like new, Chinese warranty only: https://www.marktplaats.nl/m2472822749 - Gouda (42 km), 12/256, bids from €550: https://www.marktplaats.nl/m2445599500  Refurbished: Back Market has none in stock. Refurbed has one at €982 but only delivers, no pick-up. Swappie doesn't sell OnePlus.  My pick: #1 if you want it today with warranty. #2 if you'd rather offer about €750 to a private seller. I haven't contacted anyone. Reply with a number and I'll message the seller to set up a pick-up time. - about: used OnePlus 15 to pick up today — options: 1 Used Products Amsterdam €819.99 (recommended) | 2 Alphen, offer about €750 | 3 Almere, bid | 4 Amsterdam with Watch 3 €970 | none of these — why Sam: contacting a seller and buying the phone are his calls (contacting others, money) — recommend: On his pick, message that seller on Marktplaats (or WhatsApp the shop) to set a pick-up time today; nothing bought without his yes. — context: raised by Delivery Manager (run run_56e1e630-af27-4c83-9b9c-567d51d18c3a) through the console API; the console wrote this line — about: Your words, 3 Dec";
const spine = (line: string) => `# EPIC\n\n## Waiting on\n\n${line}\n`;
const FIELD_WORDS = /(?:^|\s)[-–—]+\s*(?:label|about|options?|context|recommend|why\s+\w+|answer|unblocks?)\s*:/i;

describe("E948-S255 a field written with a plain dash is still a field", () => {
  it("T9-A118 (4-5 Dec urgent answer): no label or about words trail the body, and it stays urgent", () => {
    const [a] = parseAsks(spine(HD_A118));
    expect(a!.code).toBe("T9-A118");
    expect(a!.question).not.toMatch(FIELD_WORDS);
    expect(a!.question.endsWith("Via Col di…")).toBe(true);
    expect(a!.urgent).toBe(true);
    expect(a!.aboutAll?.[0]).toMatch(/^He booked Chiara Lodge/);
    expect(a!.options.length).toBe(2);
  });

  it("T9-A12 (3 Dec, an ask the Delivery Manager raised): its `- about:` is read as the topic", () => {
    const [a] = parseAsks(spine(E0_A12));
    expect(a!.question).not.toMatch(FIELD_WORDS);
    expect(a!.question.endsWith("set up a pick-up time.")).toBe(true);
    expect(a!.aboutAll?.[0]).toBe("used OnePlus 15 to pick up today");
    expect(a!.options.length).toBe(5);
    expect(a!.why).toMatch(/^contacting a seller/);
  });

  it("the card keeps its id: the ids are made from the question as the line read before", () => {
    const [a] = parseAsks(spine(HD_A118));
    expect(a!.idQuestion).toMatch(/— label: urgent - about: He booked Chiara Lodge/);
    const uncoded = HD_A118.replace("[ask T9-A118: decide", "[ask: decide");
    const [u] = parseAsks(spine(uncoded));
    const before = u!.idQuestion!;
    expect(askItemId("home", "EPIC.md", null, u!.idQuestion ?? u!.question, u!.code)).toBe(askLegacyId("home", "EPIC.md", null, before));
  });

  it("a dash in his own words stays: only a dash before a field key splits", () => {
    const line = "- [ask T1-A1: decide @Sam since 2026-12-04] Train Brussels - Venice or fly - which one? — recommend: train - context: the price";
    const [a] = parseAsks(spine(line));
    expect(a!.question).toBe("Train Brussels - Venice or fly - which one?");
    expect(a!.recommend).toBe("train");
    expect(a!.contextText).toBe("the price");
    expect(a!.idQuestion).toBeUndefined();
    expect(flatFieldsApart("a – about: b")).toBe("a — about: b");
  });

  it("the writer: a new urgent line keeps ` — about:` (one line flattened every ` — ` to ` - ` and gave back all but about)", () => {
    const q = "Urgent. The answer to your urgent ask: Phone. — label: urgent — about: Phone in Amsterdam — options: Got it: nothing more to do | Not enough: say what you still need";
    const line = askLine("X-A1", { question: q, askedBy: "the Team desk (urgent ask watch)", kind: "decide" }, "2026-12-06");
    expect(line).toContain("— label: urgent — about: Phone in Amsterdam — options:");
    expect(line).not.toMatch(/\s-\s(?:label|about|options):/);
  });

  it("the production path: spines.py glues `- about:` into the question; the file's own line reads it apart, the id stays", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "console-e948s255-"));
    try {
      fs.writeFileSync(path.join(dir, "EPIC.md"), spine(HD_A118));
      // the entry as spines.py --json printed it for this line (2026-12-06)
      const entry = {"code": "T9-A118", "who": "Sam", "ask": "decide", "question": "Urgent. The answer to your urgent ask: He booked Chiara Lodge, Via Podgora 28, Mestre: tonight's route from Treviso airport (T9-S170). What changed: you had the notice that it arrived; this is the answer. The result: http://host1.example.com:9204/slovenia/#tonight-mestre . Live: http://host1.example.com:9204/slovenia/#tonight-mestre FIRST, before you board: message Chiara Lodge yourself. Its check-in ends at 20:00 and you reach the door about 20:40. A guest review says late check-in is a paid extra. Ask: is someone there to let you in, or is there a self check-in or key box code; is there a late fee; which door or bell. Booking.com app, phone +39 041 929348, or info@example.com. A ready message is on the page. Google lists an airport shuttle: ask its price in the same message if you want it. Route: ATVO bus 351 from the airport 20:00, at Mestre FS (railway station stop, Viale Stazione) 20:30, EUR 12. Then walk 480 m, 7 min: Via Piave, Via Col di… — label: urgent - about: He booked Chiara Lodge, Via Podgora 28, Mestre: tonight's route from Treviso airport (T9-S170)", "steps": null, "options": ["Got it: nothing more to do", "Not enough: say what you still need"], "recommend": null, "unblocks": null, "effort": null, "context": "raised by the Team desk (urgent ask watch) through the console API; the console wrote this line — about: The answer to your urgent ask", "impact": null, "risk": null, "why": null, "since": "2026-12-05", "row": null, "state": "open", "answer": null, "outcome": null, "superseded_by": null};
      const [a] = asksFor(dir, "EPIC.md", [entry]);
      expect(a!.question).not.toMatch(FIELD_WORDS);
      expect(a!.question.endsWith("Via Col di…")).toBe(true);
      expect(a!.idQuestion).toBe(entry.question);
      expect(a!.urgent).toBe(true);
      expect(a!.options.length).toBe(2);
      expect(a!.line).toBe(4);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
