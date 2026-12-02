import { describe, expect, it } from "vitest";
import { openHeldNote, routedHeldSection, type RoutedHeld } from "../src/inbox/heldRoute.js";

/**
 * The overall check asked a new "Rewrite or drop held ask <CODE>" desk note every wake, so a world whose manager was off
 * held 8 notes about the same two asks. An ask that already has
 * an open note from this world in its owner's inbox is listed as sent, with whether its manager is on, and asks no new one.
 */
const here = (r: string) => r === "acme/home" || r === "/srv/repos/home";
const note = (file: string, about: string, status = "open", replyTo = "acme/home") => ({ file, about, status, replyTo });
const held = (code: string, extra: Partial<RoutedHeld> = {}): RoutedHeld => ({
  code,
  repo: "side",
  path: "docs/spines/root.md",
  line: 37,
  question: "Urgent. The answer to your urgent ask: Bus now",
  reason: "it cites none of his words",
  milestoneId: "ms_side",
  goal: "Side",
  why: "manager off",
  managerOn: false,
  ...extra,
});

describe("a held ask gets one rewrite-or-drop note", () => {
  it("finds this world's open note naming the code, alone or with another code", () => {
    expect(openHeldNote([note("desk/inbox/a.md", "Rewrite or drop held ask T9-A5")], "T9-A5", here)).toBe("desk/inbox/a.md");
    expect(openHeldNote([note("desk/inbox/b.md", "Rewrite or drop held asks T9-A5 and T9-A8 (bus and walk)")], "T9-A8", here)).toBe("desk/inbox/b.md");
  });

  it("ignores an answered note, another world's note, another code and a code that only starts the same", () => {
    expect(openHeldNote([note("a.md", "Rewrite or drop held ask T9-A5", "answered")], "T9-A5", here)).toBeUndefined();
    expect(openHeldNote([note("a.md", "Rewrite or drop held ask T9-A5", "open", "acme/other")], "T9-A5", here)).toBeUndefined();
    expect(openHeldNote([note("a.md", "Rewrite or drop held ask T9-A50")], "T9-A5", here)).toBeUndefined();
    expect(openHeldNote([note("a.md", "Something else about T9-A5")], "T9-A5", here)).toBeUndefined();
    expect(openHeldNote([note("a.md", "Rewrite or drop held ask T9-A5")], undefined, here)).toBeUndefined();
  });

  it("the wake lists a sent one as `note already sent <path>; its manager is off` and asks no new note", () => {
    const s = routedHeldSection([held("T9-A5", { noteSent: "side/desk/inbox/a.md" }), held("T9-A8", { noteSent: "side/desk/inbox/b.md", managerOn: true, why: "not acted on in 2 h" })], "home")!;
    expect(s).toContain("T9-A5 · Side · side/docs/spines/root.md:38: note already sent side/desk/inbox/a.md; its manager is off. Send no new note.");
    expect(s).toContain("note already sent side/desk/inbox/b.md; its manager is on");
    expect(s).not.toContain("desk_note.py send");
    expect(s).not.toContain("(another world: desk note)");
  });

  it("a new held ask still asks for its note, beside the ones already sent", () => {
    const s = routedHeldSection([held("T9-A5", { noteSent: "side/desk/inbox/a.md" }), held("T9-A9")], "home")!;
    expect(s).toContain("desk_note.py send");
    expect(s).toMatch(/- T9-A9 · Side · manager off · side\/docs\/spines\/root\.md:38 \(another world: desk note\)/);
    expect(s).toContain("Already sent, no new note for these:");
    expect(s.split("\n").filter((l) => l.includes("T9-A5")).every((l) => !l.includes("(another world: desk note)"))).toBe(true);
  });
});
