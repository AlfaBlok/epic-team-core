import { describe, expect, it } from "vitest";
import { inWindow, isBrokenService } from "@/lib/goalFilter";
import { isTimeBound } from "@/lib/cardKind";

// (the owner 6 Dec, vn_0c14d1ed): a Last 2 h / Last 4 h filter beside the goal labels, and a broken service always on top.
const now = Date.parse("2026-12-06T12:00:00Z");
const ago = (h: number) => new Date(now - h * 3_600_000).toISOString();

describe("inbox time window", () => {
  it("shows every card with no window", () => {
    expect(inWindow({ inboxSince: ago(30) }, null, now)).toBe(true);
  });
  it("keeps only cards that came in the last 2 or 4 hours", () => {
    expect(inWindow({ inboxSince: ago(1) }, 2, now)).toBe(true);
    expect(inWindow({ inboxSince: ago(3) }, 2, now)).toBe(false);
    expect(inWindow({ inboxSince: ago(3) }, 4, now)).toBe(true);
    expect(inWindow({ since: ago(5) }, 4, now)).toBe(false);
    expect(inWindow({ createdAt: ago(0.5) }, 2, now)).toBe(true);
  });
  it("never loses a card with no time", () => {
    expect(inWindow({}, 2, now)).toBe(true);
  });
  it("always keeps a broken service", () => {
    const card = { inboxSince: ago(40), face: { title: "A page explained why your WhatsApp notes stop saving, and the fix." } };
    expect(isBrokenService(card)).toBe(true);
    expect(inWindow(card, 2, now)).toBe(true);
    expect(isBrokenService({ title: "Memory is out of space" })).toBe(true);
    expect(isBrokenService({ title: "We mapped EpicDesk's email today." })).toBe(false);
  });
  it("puts a broken service in Urgent", () => {
    expect(isTimeBound({ id: "a", face: { title: "Your WhatsApp notes stopped saving" } } as never, now)).toBe(true);
    expect(isTimeBound({ id: "b", face: { title: "A logo was made for the clinic." } } as never, now)).toBe(false);
  });
  // E948-S313 next round (the owner 9 Dec 11:11Z, vn_cc6048bd: "Right now there is not even an urgent section when I filter by
  // the last two hours"): whatever sits in Urgent shows under every time window.
  it("keeps every urgent card and ask under the 2 and 4 hour windows", () => {
    const ticketUrgent = { id: "u1", inboxSince: ago(30), ticket: { urgency: "urgent" } };
    const stamped = { id: "u2", inboxSince: ago(30), urgent: "urgent" as const };
    const ask = { id: "u3", since: ago(30), urgent: true };
    for (const c of [ticketUrgent, stamped, ask]) {
      expect(inWindow(c as never, 2, now)).toBe(true);
      expect(inWindow(c as never, 4, now)).toBe(true);
    }
    expect(inWindow({ id: "n", inboxSince: ago(30), ticket: { urgency: "normal" } } as never, 2, now)).toBe(false);
    expect(inWindow({ id: "s", inboxSince: ago(30), urgent: null } as never, 2, now)).toBe(false);
  });
});
