import { describe, expect, it } from "vitest";
import { objectiveCards, readAge, ticketsNow } from "../src/objectives.js";
import { objectiveText, waitsRule } from "../src/voice/inbox.js";
import { coachKnows } from "../src/voice/coach.js";

/**
 * His call 14 Dec (call_ba11b075): "what is left? Why is it still ongoing? ... it has been 12 hours, I am struggling to
 * believe you." The voice said steps six and seven were "in work right now" and "ongoing means there is an active
 * worker", from a day-old chat line, while both tickets had ended live and sat in his review. A key result's line now
 * carries its reading, how old it is and each ticket's status read live from its row.
 */
const t = (code: string, status: string, state = "green") => ({ code, kind: "ticket", status, state });
const at = new Date(Date.now() - 20 * 60_000).toISOString().slice(0, 16) + "Z";
const body = {
  nodes: [
    {
      id: "kernel-keep-clear-priorities",
      kind: "pursuit",
      name: "Kernel: Keep clear priorities",
      greens: 0,
      total: 1,
      rank: 1,
      keyResults: [
        {
          label: "The blueprint refactor is complete",
          state: "red",
          value: "6 of 7",
          measuredAt: at,
          note: "live on production: steps 3 (10 Dec), 4 (12 Dec), 5 (12 Dec), 6 (13 Dec), 7 (13 Dec), 9 (13 Dec); not live: step 8 The objective manager as its own persona, waits on Sam's word",
          target: "7 of 7",
          work: [t("E907-S1", "review"), t("E907-S2", "review (live 84cc07)"), t("E907-S3", "active", "amber"), t("E907-S1", "review")],
        },
      ],
    },
  ],
};

describe("the call voice reads what is true now", () => {
  const k = objectiveCards(body as never)[0].keyResults[0];

  it("each ticket with its status now, once", () => {
    expect(k.now).toEqual(["E907-S1 review", "E907-S2 review", "E907-S3 active"]);
    expect(ticketsNow(body.nodes[0].keyResults[0].work as never, 2)).toEqual(["E907-S1 review", "E907-S2 review", "+1 more"]);
  });

  it("its number says how old it is, and when it may be out of date", () => {
    expect(k.read).toBe("read 20 min ago");
    expect(readAge("2026-12-14T03:00Z", Date.parse("2026-12-14T11:27:00Z"))).toBe("read 8 h ago, may be out of date");
    expect(readAge(undefined)).toBeUndefined();
  });

  it("read_objective and the brief carry the reading and the tickets now", () => {
    const text = objectiveText(objectiveCards(body as never)[0] as never, 1, 1);
    expect(text).toContain("now 6 of 7 (read 20 min ago)");
    expect(text).toContain("its reading: live on production: steps 3 (10 Dec)");
    expect(text).toContain("its tickets now: E907-S1 review, E907-S2 review, E907-S3 active");
    const brief = coachKnows(objectiveCards(body as never) as never);
    expect(brief).toContain("step 8 The objective manager as its own persona, waits on Sam's word");
    expect(brief).toContain("its tickets now: E907-S1 review");
  });

  it("one rule: history is what was true then, a worker only when a ticket says active", () => {
    expect(waitsRule()).toContain("earlier calls and chat lines say what was true then, never now");
    expect(waitsRule()).toContain("only when its tickets now say active or ready");
  });
});
