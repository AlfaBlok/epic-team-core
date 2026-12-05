import { describe, expect, it } from "vitest";
import { askLead, cardHeading, cardBody } from "@/lib/askLead";
import { statusQuestion } from "@/lib/pending";

/**
 * (the owner 5 Dec, his phone screenshot: "duplicate cards waiting on decision from me with no text at
 * all. Many like these"): his urgent answer cards read "What do you decide on Urgent?". The card leads with the subject.
 */
const CLOSED_ANSWER =
  "Urgent. The answer to your urgent ask, which the team closed before you saw it: Phone: buy in Italy or Slovenia instead, and the trip Brussels to Venice to Piran. What changed: new answer, 'Phone: buy it in Italy or Slovenia, the eSIM adapter comes with you'. Your words: \"I found a cheap flight from brussels to Venice\" (Log/2026-12-04.md#^e-71cd47). The team's words on its first card: answered by the home Delivery Manager on WhatsApp";
const PLAIN_ANSWER =
  "Urgent. The answer to your urgent ask: He booked Chiara Lodge, Via Podgora 28, Mestre: tonight's route from Treviso airport (trip week). What changed: you had the notice that it arrived; this is the answer. The result: https://pages.example/trip/#tonight .";
const FALLBACK =
  "Urgent. the One-offs team could not answer your urgent ask in time, so the desk answers itself: Tomorrow: Zandvoort to Charleroi airport for an 18:00 flight. Your words: \"the train is very expensive\". Why: its Delivery Manager is switched off.";
const TEST = "Urgent. TEST. The answer to your urgent ask: Tonight's bed in Mestre. What changed: new answer, 'Chiara Lodge, 62 euro'.";

describe("an urgent answer card leads with its subject", () => {
  it("the Blocked card's question is the subject, never 'Urgent'", () => {
    const q = statusQuestion({ kind: "ask", ask: "decide", title: "One-offs", question: CLOSED_ANSWER });
    expect(q.question).toBe("Phone: buy in Italy or Slovenia instead, and the trip Brussels to Venice to Piran");
    expect(q.answer).toBe("Phone: buy it in Italy or Slovenia, the eSIM adapter comes with you");
    expect(q.question).not.toMatch(/urgent/i);
  });
  it("the desk's own answer and a plain answer card read the same way", () => {
    expect(statusQuestion({ kind: "ask", ask: "decide", title: "x", question: FALLBACK }).question).toBe("Tomorrow: Zandvoort to Charleroi airport for an 18:00 flight");
    expect(statusQuestion({ kind: "ask", ask: "decide", title: "x", question: PLAIN_ANSWER }).question).toBe(
      "He booked Chiara Lodge, Via Podgora 28, Mestre: tonight's route from Treviso airport (trip week)",
    );
  });
  it("a TEST card says TEST before its subject", () => {
    const q = statusQuestion({ kind: "ask", ask: "decide", title: "x", question: TEST });
    expect(q.question).toBe("TEST: Tonight's bed in Mestre");
    expect(q.answer).toBe("Chiara Lodge, 62 euro");
  });
  it("the full card's lead and heading are the subject, and its body keeps the rest", () => {
    const lead = askLead({ ask: "decide", question: CLOSED_ANSWER });
    expect(lead.what).toBe("Phone: buy in Italy or Slovenia instead, and the trip Brussels to Venice to Piran");
    const h = cardHeading({ question: CLOSED_ANSWER });
    expect(h).not.toMatch(/^urgent|what do you decide/i);
    expect(h.startsWith("Phone: buy in Italy")).toBe(true);
    expect(cardBody({ question: CLOSED_ANSWER }, h)).toMatch(/What changed: new answer/);
  });
  it("any other ask is read as before", () => {
    expect(statusQuestion({ kind: "ask", ask: "decide", title: "x", question: "Urgent. Which seller do we contact first?" }).question).toBe("Which seller do we contact first?");
  });
});
