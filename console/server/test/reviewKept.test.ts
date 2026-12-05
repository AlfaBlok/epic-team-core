import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { ownerName } from "../src/identity.js";
import { hisAsk, keep, keptLine, settled, type KeepItem } from "../src/review/kept.js";

/**
 * E948-S253 (the owner, chat 5 Dec ~17:10Z: "I asked for itinerary ideas, can't see anything ... Did we lose? Why we
 * continue to lose things?"): a card he was shown never vanishes while it is reworked or held, and a row he asked for
 * that the review gate holds shows one quiet line, never the failing card.
 */
const card = (id: string, o: Partial<KeepItem> = {}): KeepItem => ({
  id,
  ref: id.toUpperCase(),
  repo: "house",
  path: "EPIC.md",
  title: `Trip options, his voice note vn_a178f747 (${id})`,
  status: "review",
  state: "review",
  verdict: { kind: "card" },
  face: { about: "Sunday trip options", title: "The Sunday trip options were set out in one page." },
  ...o,
});

function setup(start = "2026-12-05T16:25:00Z") {
  const db = openDb(":memory:");
  let t = new Date(start).getTime();
  const status = new Map<string, string | undefined>();
  const pressed = new Set<string>();
  const d = {
    db,
    now: () => new Date(t),
    statusOf: (_r: string, _p: string, ref: string) => status.get(ref),
    pressedSince: (id: string) => pressed.has(id),
  };
  return { d, status, pressed, tick: (min: number) => (t += min * 60_000) };
}

describe("kept cards (E948-S253)", () => {
  it("a card sent back to work without his press stays, buttons off, with its new-version line", () => {
    const { d, status, tick } = setup();
    const a = card("e907-s3");
    expect(keep(d, [a], [a])).toEqual([]);
    tick(15);
    status.set("E907-S3", "active (iteration 2, Delivery Manager)");
    const out = keep<KeepItem>(d, [], []);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe("e907-s3");
    expect(out[0].face?.about).toBe("Sunday trip options");
    expect(out[0].kept).toMatchObject({ kind: "updating", shown: true, late: false, since: "2026-12-05T16:40:00.000Z", backBy: "2026-12-05T17:40:00.000Z" });
    expect(keptLine(out[0].kept!)).toBe("Being updated, new version at ~17:40");
    tick(61);
    expect(keep<KeepItem>(d, [], [])[0].kept!.late).toBe(true);
  });

  it("the new version held by the gate keeps the last good one, then the real card takes its place", () => {
    const { d, tick } = setup();
    const a = card("e907-s3");
    keep(d, [a], [a]);
    tick(10);
    const held = card("e907-s3", { verdict: { kind: "needs-rewriting" }, face: { about: "BROKEN NEW VERSION" } });
    const out = keep(d, [], [held]);
    expect(out).toHaveLength(1);
    expect(out[0].face?.about).toBe("Sunday trip options");
    expect(out[0].kept).toMatchObject({ kind: "checking", shown: true, late: false });
    tick(31);
    expect(keep(d, [], [held])[0].kept!.late).toBe(true);
    const v2 = card("e907-s3", { face: { about: "Sunday trip options v2" } });
    expect(keep(d, [v2], [v2])).toEqual([]);
  });

  it("a row he asked for held before he ever saw it shows one quiet line, never the failing card", () => {
    const { d, tick } = setup();
    const held = card("e907-s3", { verdict: { kind: "needs-rewriting" }, summary: "secret failing text", face: { about: "Sunday trip options", title: "x" } });
    const out = keep(d, [], [held]);
    expect(out).toHaveLength(1);
    expect(out[0].kept).toMatchObject({ kind: "checking", shown: false, subject: "Sunday trip options" });
    expect(out[0].face).toBeUndefined();
    expect(out[0].summary).toBeUndefined();
    expect(keptLine(out[0].kept!)).toBe("Sunday trip options: ready, being checked, back in minutes (held 16:25)");
    tick(31);
    const late = keep(d, [], [held])[0].kept!;
    expect(late.late).toBe(true);
    expect(late.since).toBe("2026-12-05T16:25:00.000Z");
    // a row the team raised on its own is held quietly with the team, as before
    const theirs = card("e6-s1", { title: "Tidy the logs", verdict: { kind: "needs-evidence" } });
    expect(keep(d, [], [theirs]).map((i) => i.id)).toEqual([]);
  });

  it("his press, a close, a snooze or the row gone ends the kept card", () => {
    const { d, status, pressed } = setup();
    const ids = ["a1", "a2", "a3", "a4", "a5"];
    const cs = ids.map((i) => card(i));
    keep(d, cs, cs);
    status.set("A1", `done (approved by ${ownerName()} 2026-12-05)`);
    status.set("A2", `active (iteration 2, relaunched by ${ownerName()} 2026-12-05: more coast)`);
    pressed.add("a3");
    status.set("A3", "active");
    status.set("A4", "done (no confirm: folded)");
    // A5: row gone (statusOf undefined)
    expect(keep<KeepItem>(d, [], [])).toEqual([]);
    const sn = card("b1");
    keep(d, [sn], [sn]);
    expect(keep(d, [], [{ ...sn, snoozedUntil: "2026-12-06" }])).toEqual([]);
  });

  it("TEST rows are kept only on the test list, never on his", () => {
    const { d, status } = setup();
    const t = card("t9-s1", { test: true });
    keep({ ...d, test: true }, [t], [t]);
    status.set("T9-S1", "active");
    expect(keep<KeepItem>(d, [], [])).toEqual([]);
    const out = keep<KeepItem>({ ...d, test: true }, [], []);
    expect(out.map((i) => [i.id, i.kept?.kind])).toEqual([["t9-s1", "updating"]]);
  });

  it("knows his asks and settled rows", () => {
    expect(hisAsk("Trip briefing: his voice note vn_a178f747")).toBe(true);
    expect(hisAsk(`dispatch (${ownerName()}'s ask, L-37)`)).toBe(true);
    expect(hisAsk("His chat 5 Dec: diagnose")).toBe(true);
    expect(hisAsk("Tidy the logs, raised by the Delivery Manager")).toBe(false);
    expect(settled(undefined)).toBe(true);
    expect(settled(`superseded (denied by ${ownerName()} 2026-12-01)`)).toBe(true);
    expect(settled("active (iteration 2)")).toBe(false);
  });
});
