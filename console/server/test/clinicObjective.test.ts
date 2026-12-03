import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { placeObjective } from "../src/clinicObjective.js";
import { SETUP_OBJECTIVES_MAX } from "../src/clinicSetup.js";

// a clinic's objective said on a call is placed one way, whichever call (Catalan intake or Spanish set-up) hears it.
describe("one way to add a clinic's objective", () => {
  it("cleans the words once and appends, replaces by number, stops at the most", () => {
    expect(placeObjective(0, { goal: "  No perder llamadas | a la hora de comer ", measure: "llamadas perdidas" })).toEqual({ n: 1, objective: { goal: "No perder llamadas a la hora de comer", measure: "llamadas perdidas" } });
    expect(placeObjective(2, { goal: "Más primeras visitas", number: "1" })).toMatchObject({ n: 1 });
    expect(placeObjective(2, { goal: "Más primeras visitas", number: "9" })).toMatchObject({ n: 3 });
    expect(placeObjective(1, { goal: "" })).toEqual({ missing: true });
    expect(placeObjective(SETUP_OBJECTIVES_MAX, { goal: "Una más" })).toEqual({ full: true });
    expect(placeObjective(SETUP_OBJECTIVES_MAX, { goal: "Cambiada", number: "2" })).toMatchObject({ n: 2 });
  });

  it("is the only add_objective in the clinic calls: neither call file keeps its own copy", () => {
    for (const f of ["clinicIntake.ts", "clinicDemo.ts"]) {
      const src = fs.readFileSync(path.join(__dirname, "../src", f), "utf8");
      const block = src.slice(src.indexOf('name === "add_objective"'), src.indexOf('name === "add_objective"') + 900);
      expect(block, f).toContain("placeObjective(");
      expect(block, f).not.toContain("objectiveIn(");
    }
  });
});
