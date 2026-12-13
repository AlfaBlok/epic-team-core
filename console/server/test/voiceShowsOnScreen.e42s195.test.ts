import { describe, expect, it, vi } from "vitest";
import { objectiveStep, SCREEN_RULE, walk, type InboxCard, type ObjectiveCard } from "../src/voice/inbox.js";
import { INBOX_TOOLS, SHOW_TOOL, voiceInstructions } from "../src/voice/voice.js";
import { coachInstructions } from "../src/voice/coach.js";
vi.hoisted(async () => (await import("../src/identity.js")).setIdentity({ owner: "Sam" }));

// his call call_1a3080f1 (13 Dec): "Can you put it on my screen?" ... "Tell me the code." The desk call opens a card by
// its code and any page by voice (show_on_screen, the page answers it); both desk voices are told to use it.

const cards: InboxCard[] = [
  { kind: "review", id: "rv1", code: "E907-S3", title: "A logo was made." },
  { kind: "ask", id: "w_10", code: "E907-A1", title: "Your weekly yes on the objectives list." },
];

describe("call_1a3080f1: a card by its code, and the screen tool", () => {
  it("read_card finds a card by its code (any case) and says plainly when it is not in his inbox", () => {
    const s = walk(cards, 0, "read_card", { code: "e907-a1" });
    expect(s).toMatchObject({ id: "w_10", place: "card 2 of 2", pos: 2 });
    const none = walk(cards, 1, "read_card", { code: "E907-A9" });
    expect(none.id).toBeUndefined();
    expect(none.pos).toBe(1);
    expect(none.note).toMatch(/not one of the 2 cards/);
    expect(JSON.stringify(INBOX_TOOLS)).toContain('"code"');
  });

  it("the objective it reads carries its name, so his screen opens it under that name", () => {
    const list = [{ id: "kernel", name: "Kernel: Keep clear priorities", light: "red", krs: "0 of 4", keyResults: [], stands: "" }] as ObjectiveCard[];
    expect(objectiveStep(list, 0, "read_objective", { number: 1 })).toMatchObject({ id: "kernel", title: "Kernel: Keep clear priorities" });
  });

  it("show_on_screen opens his inbox, objectives, chat, one objective or one card, and both desk voices know it", () => {
    expect(SHOW_TOOL.name).toBe("show_on_screen");
    expect(SHOW_TOOL.parameters.properties.page.enum).toEqual(["inbox", "objectives", "home", "chat", "objective", "card"]);
    expect(voiceInstructions()).toContain(SCREEN_RULE);
    expect(coachInstructions()).toContain(SCREEN_RULE);
  });
});
