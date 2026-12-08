import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { Hono } from "hono";
import { mountCardFolds } from "../src/inbox/cardFolds.js";

/**
 * E948-S307: a card folded to its title line stays folded on every device until it is opened again. The console keeps
 * the folded slots (a view mark, no row means open) and a persona run never folds a card.
 */
function app() {
  const db = new Database(":memory:");
  const api = new Hono();
  let t = Date.parse("2026-12-08T16:00:00Z");
  mountCardFolds(api, db, () => (t += 1000));
  const post = (body: unknown, headers: Record<string, string> = {}) => api.request("/card-folds", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers } });
  const list = async () => ((await (await api.request("/card-folds")).json()) as { folded: { slot: string }[] }).folded.map((f) => f.slot);
  return { post, list };
}

describe("card folds", () => {
  it("every card starts open: nothing is folded", async () => {
    expect(await app().list()).toEqual([]);
  });

  it("a fold is kept and read back by any device, an Expand removes it", async () => {
    const a = app();
    expect((await a.post({ slot: "review:hd-s228", folded: true })).status).toBe(200);
    expect((await a.post({ slot: "ask:x1", folded: true })).status).toBe(200);
    expect(await a.list()).toEqual(["review:hd-s228", "ask:x1"]);
    // folding twice keeps one row
    await a.post({ slot: "review:hd-s228", folded: true });
    expect((await a.list()).filter((s) => s === "review:hd-s228")).toHaveLength(1);
    await a.post({ slot: "review:hd-s228", folded: false });
    expect(await a.list()).toEqual(["ask:x1"]);
  });

  it("refuses a bad body and a persona's run", async () => {
    const a = app();
    expect((await a.post({ slot: "no slot here", folded: true })).status).toBe(400);
    expect((await a.post({ slot: "review:1" })).status).toBe(400);
    expect((await a.post({ slot: "review:1", folded: true }, { "x-console-run": "run_1" })).status).toBe(403);
    expect(await a.list()).toEqual([]);
  });
});
