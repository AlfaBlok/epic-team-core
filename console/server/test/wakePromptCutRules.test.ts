import { describe, expect, it } from "vitest";
import { buildWakePrompt } from "../src/wakePrompt.js";
import { wakeProtocol } from "../src/cycle/prompts.js";
import { deskInboxSection, type DeskNote } from "../src/desk/inbox.js";
import { REVIEW_RULE } from "../src/review/review.js";
import { ASK_GATE_RULE } from "../src/inbox/askGate.js";
import { ASK_TYPE_RULES, ASK_WRITING_RULE, VISUAL_FIRST_RULE } from "../src/inbox/asks.js";
import { isTenantSafe } from "../src/auth/routeScope.js";

/**
 * The Delivery Manager's wake prompt was 125 KB on 3 Dec 04:57Z. The long rules a wake needs only at one moment
 * (review card, page, ask) are served whole at GET /api/wake-rules and the wake carries one line for each; the desk inbox
 * lists the newest notes, not the oldest six in full every wake. Nothing is dropped: every moved rule is served word for word.
 */
const dm = { name: "Delivery Manager", remit: "Run E4.", skills: [], mayWrite: false };
const ms = { title: "E4", repo: "Acme/poly-maker", path: "docs/E4.md", owner: "" };
const protocol = () =>
  wakeProtocol({ base: "http://c", run: { id: "run_1" }, assignment: { id: "asg_1", writeEnabled: true, writeScope: "spine" }, milestone: { id: "ms_1" }, persona: { id: "p_1", name: "Delivery Manager" } } as never);

describe("the wake's long rules move behind a pointer, never dropped", () => {
  it("the closing steps carry a line for the review and page rules, not their 9 KB", async () => {
    const p = buildWakePrompt(dm, ms);
    expect(p).not.toContain(REVIEW_RULE);
    expect(p).not.toContain(VISUAL_FIRST_RULE);
    expect(p).toContain("/wake-rules?part=review");
    expect(p).toContain("/wake-rules?part=pages");
    expect(p).toContain("root L-43");
    expect(p).toContain("scripts/feature_gap.py");
    expect(p.length).toBeLessThan(12_000);
    const { wakeRulesText } = await import("../src/wakeRules.js");
    expect(wakeRulesText("review")).toContain(REVIEW_RULE);
    expect(wakeRulesText("pages")).toContain(VISUAL_FIRST_RULE);
  });
  it("section C keeps the tiers and points to how an ask is written; the gate rule is served, never `undefined`", async () => {
    const t = protocol();
    expect(t).toContain("Tier ask: ONLY irreversible data loss");
    expect(t).toContain("/wake-rules?part=asks");
    expect(t).not.toContain(ASK_WRITING_RULE);
    expect(t).not.toMatch(/^\s*undefined\s*$/m);
    const { wakeRulesText } = await import("../src/wakeRules.js");
    const asks = wakeRulesText("asks")!;
    expect(ASK_GATE_RULE).toBeTruthy();
    expect(asks).toContain(ASK_GATE_RULE);
    expect(asks).not.toMatch(/^undefined$/m);
    // every rule of the full list is in the wake or served
    for (const l of ASK_TYPE_RULES.filter(Boolean)) expect(t.includes(l) || asks.includes(l)).toBe(true);
  });
  it("GET /api/wake-rules is open to every world (no data in it); an unknown part is refused", async () => {
    expect(isTenantSafe("GET", "/api/wake-rules")).toBe(true);
    const { wakeRulesText } = await import("../src/wakeRules.js");
    expect(wakeRulesText("nope")).toBeUndefined();
    expect(wakeRulesText()).toContain("## asks: read before you write an ask");
  });
});

const note = (i: number, extra: Partial<DeskNote> = {}): DeskNote =>
  ({
    file: `desk/inbox/2026-11-${String(10 + Math.floor(i / 40)).padStart(2, "0")}-w-note-${String(i).padStart(3, "0")}.md`,
    from: i % 3 ? "social" : "notes",
    about: `Note ${i}: something the other world asked about, in one plain line of about eighty characters`,
    replyTo: "acme/social",
    status: "open",
    body: "A paragraph of the note's body. ".repeat(60),
    ...extra,
  }) as DeskNote;

describe("the desk inbox lists the newest notes", () => {
  it("711 open notes fit in under 6,000 characters (10,100 on 3 Dec): newest first, the rest counted by sender", () => {
    const s = deskInboxSection(Array.from({ length: 711 }, (_, i) => note(i)), "home_repo")!;
    expect(s.length).toBeLessThan(6_000);
    expect(s.indexOf("note-710.md")).toBeGreaterThan(0);
    expect(s).not.toContain("note-000.md");
    expect(s).toMatch(/…and \d+ more open notes, older, the oldest from 2026-11-10 \(social \d+, notes \d+\)/);
  });
});
