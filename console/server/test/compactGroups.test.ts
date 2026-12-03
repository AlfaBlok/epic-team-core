import { describe, expect, it } from "vitest";
import { parseCompact, stampCompact } from "../src/inbox/compactGroups.js";

// E948-S244 (note e-25438b): related cards sit together under one line; every card stays a card with its own buttons.
const file = parseCompact(
  JSON.stringify({
    at: "2026-12-03T06:00:00Z",
    groups: [
      { id: "buy-house", topic: "House", page: "http://h:19244/buy-house/", members: [{ id: "rv_a", repo: "repo-a", ref: "E907-S1" }, { id: "rv_b" }, { id: "rv_old", repo: "repo-b", ref: "E907-S3" }] },
      { id: "kernel", topic: "Kernel", members: [{ id: "rv_k1" }, { id: "rv_k2" }] },
    ],
  }),
);

describe("inbox compact groups", () => {
  it("stamps each listed card of a group with two or more listed, by id or repo and row", () => {
    const out = stampCompact([{ id: "rv_a" }, { id: "rv_x", repo: "repo-b", ref: "E907-S3" }, { id: "rv_c" }, { id: "rv_k1" }], file);
    expect(out[0].compact).toEqual({ id: "buy-house", topic: "House", page: "http://h:19244/buy-house/", size: 2, at: "2026-12-03T06:00:00Z" });
    expect(out[1].compact?.id).toBe("buy-house"); // its card id changed since the pass: found by its row
    expect(out[2].compact).toBeUndefined();
    expect(out[3].compact).toBeUndefined(); // one kernel card left on the list: no group
    expect(out.map((i) => i.id)).toEqual(["rv_a", "rv_x", "rv_c", "rv_k1"]); // nothing dropped, the order kept
  });
  it("a missing or broken file changes nothing", () => {
    const items = [{ id: "rv_a" }, { id: "rv_b" }];
    expect(stampCompact(items, parseCompact("{nope"))).toBe(items);
    expect(stampCompact(items, undefined)).toBe(items);
    expect(parseCompact(JSON.stringify({ groups: "x" }))).toBeUndefined();
  });
});
