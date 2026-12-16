import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { CARD_NOTE_HEAD, SPILL_HEAD, cardNoteLine, createVoiceSpill } from "../src/voice/spill.js";
import { soloLine } from "../src/desk/desk.js";
import { consoleLine, requestIdOf } from "../src/desk/requests.js";

/**
 * (the owner's chat, 16 Dec 09:19: "I sent voice notes here they get lost"; his yes on the card that followed): a voice note
 * spoken on a card also shows in his desk chat, once per note, his words whole, and never as a request of its own.
 */
const note = { id: "vn_1a2b3c4d", world: "acme", where: "card: Why are the blueprint steps still red?", words: "Write it into the blueprint and deliver it.", audio: "https://team.example/voice/vn_1a2b3c4d" };

const db = () => openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cardnote-")), "c.db"));

describe("a note spoken on a card also shows in the chat", () => {
  it("builds one line with where he said it and his words whole", () => {
    const line = cardNoteLine(note);
    expect(line.startsWith(`${CARD_NOTE_HEAD} (vn_1a2b3c4d): card: Why are the blueprint steps still red?`)).toBe(true);
    expect(line).toContain("His words: Write it into the blueprint and deliver it.");
    expect(line).toContain("do not place it again");
    expect(line).toContain(note.audio);
  });

  it("tells the desk once per note, with no model check, and retries a refusal", async () => {
    const told: { world: string; text: string; id: string }[] = [];
    let refuse = true;
    let t = Date.parse("2026-12-16T10:00:00Z");
    const spill = createVoiceSpill({
      db: db(),
      now: () => t,
      tell: async (world, text, id) => {
        if (refuse) return "desk busy";
        told.push({ world, text, id });
        return true;
      },
    });
    expect(await spill.card(note)).toBe("pending");
    refuse = false;
    t += 3 * 60_000;
    expect(await spill.sweep()).toBe(1);
    expect(told).toHaveLength(1);
    expect(told[0].world).toBe("acme");
    expect(told[0].text).toBe(cardNoteLine(note));
    // a second finish of the same note never tells twice
    expect(await spill.card(note)).toBe("told");
    expect(told).toHaveLength(1);
  });

  it("skips an empty note and a console with no desk", async () => {
    const told: string[] = [];
    const spill = createVoiceSpill({ db: db(), tell: async (_w, text) => (told.push(text), true) });
    expect(await spill.card({ ...note, words: "  " })).toBeUndefined();
    expect(await createVoiceSpill({ db: db() }).card(note)).toBeUndefined();
    expect(told).toHaveLength(0);
  });

  it("shows in the chat as his note, not a folded console line, and is never a second request", () => {
    const line = cardNoteLine(note);
    expect(consoleLine(line)).toBe(false);
    expect(requestIdOf("client-thread-send:voice-spill-card:vn_1a2b3c4d", line)).toBeUndefined();
  });

  it("is sent alone, never inside a batch of console lines", () => {
    expect(soloLine(cardNoteLine(note))).toBe(true);
    expect(soloLine(`${SPILL_HEAD} (vn_1): rename the deck.`)).toBe(true);
    expect(soloLine("[step done] a step")).toBe(false);
  });
});
