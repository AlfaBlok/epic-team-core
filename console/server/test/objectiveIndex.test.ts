import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { homeRepo } from "../src/identity.js";
import {
  briefObjectiveIndex,
  CONTEXT_HEAD,
  indexRepoKey,
  OBJECTIVE_INDEX_HEAD,
  objectiveOfRow,
  readObjectiveIndex,
} from "../src/cycle/ticketContext.js";
import { workerMessage } from "../src/cycle/workerLaunch.js";

// every wake and brief of an objective opens with that objective's index, and no other objective's.
const HOUSE = [
  `## ${OBJECTIVE_INDEX_HEAD}: TEST House (its index, read before you plan)`,
  "### Places he already ruled out: never offer one again",
  "- 2026-12-09: TEST \"Granada is not even cold\" → Granada dropped",
].join("\n");
const ENGINE = `## ${OBJECTIVE_INDEX_HEAD}: TEST Engine (its index, read before you plan)\n- TEST engine line`;

function world(): { root: string; home: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oi-"));
  const home = path.join(root, homeRepo());
  fs.mkdirSync(path.join(home, "docs/objective-index"), { recursive: true });
  fs.mkdirSync(path.join(root, "house_decision"), { recursive: true });
  fs.writeFileSync(path.join(home, "docs/objective-index/buy-house.md"), HOUSE);
  fs.writeFileSync(path.join(home, "docs/objective-index/one-engine.md"), ENGINE);
  fs.writeFileSync(
    path.join(home, "docs/objective-index/map.json"),
    JSON.stringify({
      rows: { [`${homeRepo()}:E907-S3`]: "one-engine" },
      prefixes: { [`${homeRepo()}:E907`]: "keep-priorities" },
      repos: { house_decision: "buy-house" },
      aliases: { "home-gh": homeRepo() },
    }),
  );
  return { root, home };
}

describe("objective index", () => {
  it("finds a row's objective: its row first, then its prefix, then a repo of one objective", () => {
    const { home } = world();
    expect(objectiveOfRow(home, homeRepo(), "E907-S3")).toBe("one-engine");
    expect(objectiveOfRow(home, "Acme/home-gh", "E907-S9")).toBe("keep-priorities");
    expect(objectiveOfRow(home, "house_decision-HD-S230", "HD-S230")).toBe("buy-house");
    expect(objectiveOfRow(home, "one-offs", "X-1")).toBeUndefined();
    expect(objectiveOfRow(home, "house_decision", "../../etc")).toBeUndefined();
    expect(indexRepoKey("Acme/house_decision")).toBe("house_decision");
  });
  it("reads one objective's index only, and refuses an id that is a path", () => {
    const { home } = world();
    expect(readObjectiveIndex(home, "buy-house")).toContain("Granada is not even cold");
    expect(readObjectiveIndex(home, "buy-house")).not.toContain("TEST engine line");
    expect(readObjectiveIndex(home, "../x")).toBeUndefined();
    expect(readObjectiveIndex(home, "missing")).toBeUndefined();
  });
  it("a house worker's brief opens with the house index, before the ticket context, once", () => {
    const { root } = world();
    const index = briefObjectiveIndex(path.join(root, "house_decision"), "HD-S230");
    expect(index).toContain("Granada dropped");
    const context = `## ${CONTEXT_HEAD} (docs/context/HD-S230.md)\n1. TEST`;
    const m = workerMessage({ base: "http://c", runId: "run_1", parentRunId: "run_0", ticket: "HD-S230", brief: "TEST brief", context, index });
    expect(m.indexOf(OBJECTIVE_INDEX_HEAD)).toBeLessThan(m.indexOf(CONTEXT_HEAD));
    expect(m.indexOf(CONTEXT_HEAD)).toBeLessThan(m.indexOf("TEST brief"));
    expect(m).not.toContain("TEST engine line");
    const again = workerMessage({ base: "http://c", runId: "run_1", parentRunId: "run_0", ticket: "HD-S230", brief: `${index}\nTEST brief`, index });
    expect(again.split(`## ${OBJECTIVE_INDEX_HEAD}`).length).toBe(2);
  });
});
