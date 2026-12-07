import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { createStore } from "../src/store.js";
import { createAfterClose } from "../src/review/afterClose.js";
import { workerOfTicket } from "../src/review/urgentInWork.js";
import { makeRepo, spineText } from "./reviewFixture.js";

/**
 * E948-S295 (the owner's chat 7 Dec ~20:30Z): an urgent request in work is a grey line in Urgent whose only action is a
 * comment to the worker. His words are written on the row's spine (the record, L-45) and go straight into the running
 * worker's thread; with no worker running, the row's owner is woken to hand them on.
 */
const SPINE = "docs/spines/root.md";
const DECISIONS = ["## Decisions", "", "| Date | Outcome | Decision | Summary | Evidence | Revisit |", "|---|---|---|---|---|---|", ""].join("\n");
const done: (() => void)[] = [];
afterEach(() => {
  for (const f of done.splice(0).reverse()) f();
});

function world(steer?: (repo: string, code: string, text: string) => Promise<string | undefined>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "console-urgent-comment-"));
  done.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  makeRepo(dir, "home_repo", { [SPINE]: spineText("EPIC-900", "home_repo", [{ id: "E907-S3", title: "URGENT: a phone list", status: "active", evidence: "none" }]) + "\n" + DECISIONS });
  const db = openDb(path.join(dir, "console.db"));
  const store = createStore(db);
  store.createMilestone({ title: "home_repo", repo: "home_repo", path: SPINE, owner: "Sam", paused: false });
  const abs = path.join(dir, "home_repo", SPINE);
  const writer = {
    edit: async (x: { edit: (text: string, date: string) => { text: string } | { skip: string } | undefined }) => {
      const r = x.edit(fs.readFileSync(abs, "utf8"), "2026-12-07");
      if (!r || "skip" in r) return { status: "skipped" as const, reason: "skip" };
      fs.writeFileSync(abs, r.text);
      return { status: "written" as const, sha: "abc1234" };
    },
  };
  const a = createAfterClose({ store, reposRoot: dir, writer: writer as never, who: () => "Sam", ...(steer ? { steerWorker: steer } : {}) });
  return { a, spine: () => fs.readFileSync(abs, "utf8") };
}

const body = { kind: "review", repo: "home_repo", path: SPINE, ref: "E907-S3", title: "A phone list", text: "Only phones under 600 euros", stage: "urgent" };

describe("his comment on an urgent request in work (E948-S295)", () => {
  it("goes into the running worker's thread and onto the spine", async () => {
    const sent: string[][] = [];
    const w = world(async (repo, code, text) => (sent.push([repo, code, text]), "run_f1af4337"));
    const r = await w.a.comment(body);
    expect(r).toMatchObject({ steered: "run_f1af4337", sha: "abc1234" });
    expect(sent).toHaveLength(1);
    expect(sent[0].slice(0, 2)).toEqual(["home_repo", "E907-S3"]);
    expect(sent[0][2]).toContain("Only phones under 600 euros");
    expect(w.spine()).toMatch(/\| comment \| Sam's note on row E907-S3 while his urgent request is in work: "Only phones under 600 euros" \|/);
  });

  it("no worker running: the spine line stays and the owner is woken instead", async () => {
    const w = world(async () => undefined);
    const r = await w.a.comment(body);
    expect(r).not.toHaveProperty("steered");
    expect(r).toHaveProperty("wakeError");
    expect(w.spine()).toContain("Only phones under 600 euros");
  });

  it("the worker is the run in the ticket's Owner cell", () => {
    const tickets = [{ repo: "home_repo", id: "E907-S3", owner: "run_f1af4337-e3eb-4bd0-926e-3eb29b086456 — claimed 2026-12-07T20:22Z, lease until 2026-12-07T22:22Z" }];
    expect(workerOfTicket(tickets, "home_repo", "e907-s3")).toBe("run_f1af4337-e3eb-4bd0-926e-3eb29b086456");
    expect(workerOfTicket(tickets, "home_repo", "E907-S4")).toBeUndefined();
    expect(workerOfTicket([{ repo: "home_repo", id: "E907-S3", owner: "unassigned" }], "home_repo", "E907-S3")).toBeUndefined();
  });
});
