import { describe, expect, it } from "vitest";
import { wakeProtocol } from "../src/cycle/prompts.js";

// root L-103 (the owner 16 Dec: "The manager is supposed to wake up, look at the current state, specifically
// look at the key results, and ask himself the question, is there anything I can do, is there anything I can dispatch to
// move things along to get to green?"; 09:26Z "why are the objective managers waking up seeing that it is not there and
// not doing anything about it?"). The console protocol of a manager wake read "For each worker (ready row)" first and let
// a wake end `monitoring` "when nothing is to do until a time": with no ready row the Kernel manager ended monitoring ten
// times in one night while its key results were red.

const proto = (persona: string, objective?: string) =>
  wakeProtocol({
    base: "http://c",
    run: { id: "run_1" },
    assignment: { id: "asg_1", writeEnabled: true, writeScope: "spine", ...(objective ? { objective } : {}) },
    milestone: { id: "ms_1" },
    persona: { id: "p_1", name: persona },
  } as never);

describe("every manager wake runs the life cycle before any ready row", () => {
  it("a Delivery manager on an objective reads its key results first and builds and starts the step the same wake", () => {
    const text = proto("Delivery manager", "kernel");
    const life = text.indexOf("Life cycle first (root L-103)");
    expect(life).toBeGreaterThan(-1);
    expect(life).toBeLessThan(text.indexOf("For each worker (ready row)"));
    expect(text).toContain("scripts/kr_orphans.py --objective kernel");
    expect(text).toContain("scripts/kr_orphans.py write kernel <n> --by run_1 --start --console http://c");
    expect(text).toMatch(/card waiting on .*, a timed check .* never counts as moving/);
    expect(text).toContain("No ready row is never a reason to stop");
  });

  it("the Objective manager runs it too, and dispatches the step it builds", () => {
    const text = proto("Objective manager", "kernel");
    expect(text).toContain("Life cycle first (root L-103)");
    expect(text).toContain("write kernel <n> --by run_1 --start");
  });

  it("a Delivery manager over a whole milestone runs it for each objective below green", () => {
    const text = proto("Delivery manager");
    expect(text).toContain("Life cycle first (root L-103)");
    expect(text).toContain("scripts/kr_orphans.py --objective <id>");
  });

  it("a manager wake may end monitoring or idle only when nothing is stalled", () => {
    const text = proto("Delivery manager", "kernel");
    const e = text.slice(text.indexOf("E. Finish"));
    expect(e).toContain("not green with nothing moving it: 0");
    expect(e).not.toContain("`monitoring` when nothing is to do until a time or a condition");
  });

  it("other personas keep their protocol", () => {
    const text = proto("archivist");
    expect(text).not.toContain("Life cycle first");
    expect(text).toContain("`monitoring` when nothing is to do until a time or a condition");
  });
});
