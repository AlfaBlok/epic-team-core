import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { ownerName } from "../src/identity.js";
import { hisAsk, keep, keptLine, settled, shownKept, type KeepItem } from "../src/review/kept.js";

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

const linksOf = (out: unknown[], id: string) => (out as { id: string; links?: unknown }[]).find((i) => i.id === id)?.links;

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

  it("a card he was shown, held past 30 minutes with a link, reaches him as its current version", () => {
    const { d, tick } = setup();
    const a = card("e907-s4");
    keep(d, [a], [a]);
    tick(5);
    const url = "https://team.example/steps/view/sp_1/camper-high-roof/#answer";
    const held = card("e907-s4", { state: "pending_live", verdict: { kind: "needs-rewriting", reason: "card needs rewriting", problems: ["it puts the same work in front of him as E907-S6's card"] } as KeepItem["verdict"], face: { about: "High roof v2", evidence: { url } } });
    expect(keep(d, [], [held])[0].kept).toMatchObject({ kind: "checking", shown: true, late: false });
    tick(31);
    const out = keep(d, [], [held]) as (KeepItem & { landed?: { note: string } })[];
    expect(out).toHaveLength(1);
    expect(out[0].kept).toBeUndefined();
    expect(out[0].face?.about).toBe("High roof v2");
    expect(out[0].state).toBe("review");
    expect(out[0].verdict.kind).toBe("card");
    expect(out[0].landed?.note).toBe("Reached you before its check passed, so it comes to you as it is."); // E948-S294: no minutes named
  });

  it("a card kept in his inbox takes his press", () => {
    const { d } = setup();
    const a = card("e907-s5");
    keep(d, [a], [a]);
    expect(shownKept(d.db, "", "e907-s5")).toBe(true);
    expect(shownKept(d.db, "", "nope")).toBe(false);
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

  it("a quiet line keeps the one page its card opens, so no card in his inbox is without one", () => {
    const { d, status } = setup();
    // a row he asked for that went back to work before he saw a version: the page its card file points at
    const back = card("e907-s4", { state: "pending_live", verdict: { kind: "card" }, face: undefined });
    const quiet = { ...d, pageOf: (_repo: string, ref: string) => (ref === "E907-S4" ? "https://pages.example/trip/?focus=best#best" : undefined) };
    keep(quiet, [], [{ ...back, verdict: { kind: "needs-evidence" } }]);
    status.set("E907-S4", "blocked: waits on his answer");
    const out = keep(quiet, [], []);
    expect(out).toHaveLength(1);
    expect(linksOf(out, "e907-s4")).toEqual([{ url: "https://pages.example/trip/?focus=best#best", title: "Open the page" }]);
    expect((out[0] as unknown as { liveUrl: string }).liveUrl).toBe("https://pages.example/trip/?focus=best#best");
    // a held card's own link comes first; with no page anywhere the line has none (never a made-up one)
    const held = card("e907-s5", { verdict: { kind: "needs-evidence" }, face: { about: "Trip", title: "x", evidence: { url: "https://pages.example/own/" } } });
    expect(linksOf(keep(d, [], [held]), "e907-s5")).toEqual([{ url: "https://pages.example/own/", title: "Open the page" }]);
    const bare = card("e907-s6", { verdict: { kind: "needs-evidence" }, face: { about: "Trip", title: "x" } });
    expect(linksOf(keep(d, [], [bare]), "e907-s6")).toEqual([]);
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
