import { describe, expect, it } from "vitest";
import { ticketsInMotion } from "../src/desk/ticketsInMotion.js";
import { CONTEXT_BLOCK, objectivesContext } from "../src/desk/hisObjectives.js";
import type { Ticket } from "../src/tickets/ticketIndex.js";

// tonight's piles. The desk filed each new phone question as a new row because it never saw the open ones.
const NOW = Date.parse("2026-12-07T21:30:00Z");
const t = (id: string, status: string, title: string, moved: string): Ticket =>
  ({ repo: "phones", id, world: null, epic: null, spine: null, title, state: null, status, owner: null, dispatched: 0, lease_until: null, kr: [], his_words: [], made: moved, last_moved: moved, link: null, next: null, why: null }) as Ticket;

const TICKETS = [
  t("E907-S27", "review", "URGENT: alternatives to the POCO X8 Pro Max and OnePlus 15 he can get in Italy Core: reuses x", "2026-12-07T21:10:00Z"),
  t("E907-S29", "active", "URGENT: more phone options, none offered so far is good enough", "2026-12-07T20:34:00Z"),
  t("E907-S26", "done (folded into E907-S27)", "Another POCO X8 Pro Max around 370", "2026-12-07T20:58:00Z"),
  t("E907-S4", "review", "EU OnePlus 15 hunt", "2026-11-27T10:00:00Z"),
  t("E907-S2", "done (approved)", "an old one", "2026-11-20T10:00:00Z"),
];

describe("the desk sees the tickets in motion before it files", () => {
  it("lists open tickets moved lately, urgent first, and the ones closed today", () => {
    const s = ticketsInMotion(TICKETS, NOW);
    expect(s).toContain("- E907-S27 (phones) review: URGENT: alternatives to the POCO X8 Pro Max and OnePlus 15");
    expect(s).toContain("- E907-S29 (phones) active: URGENT: more phone options");
    expect(s).toMatch(/Closed today:\n- E907-S26 \(phones\) done: Another POCO/);
    expect(s).not.toContain("E907-S4");
    expect(s).not.toContain("E907-S2 ");
    expect(s).not.toContain("Core:");
    expect(s).toContain("in his review, it reopens as its next round");
  });

  it("rides inside the objectives block, so the block is still stripped whole from his words", () => {
    const block = objectivesContext(undefined, undefined, NOW, "my phone", "", ticketsInMotion(TICKETS, NOW));
    expect(block).toContain("- E907-S27 (phones) review");
    const msg = `${block}\nwhere is my phone`;
    expect(msg.replace(CONTEXT_BLOCK, "")).toBe("where is my phone");
  });

  it("stays short with many tickets", () => {
    const many = Array.from({ length: 300 }, (_, i) => t(`E9-S${i}`, "ready", `ticket number ${i} with a fairly long title to fill the line up`, "2026-12-07T20:00:00Z"));
    expect(ticketsInMotion(many, NOW).length).toBeLessThanOrEqual(1600);
  });
});
