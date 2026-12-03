import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Clinic } from "../src/clinicDemo.js";
import { buildWakePrompt } from "../src/wakePrompt.js";
import { clinicAgentSpec, specHash } from "../src/voiceAgentMaker.js";
import { birthText, parseLearnings, personaAgent, readLearnings, voiceAgentSlug, wheelLearnings } from "../src/learnings.js";

// Every agent, a persona or a voice agent, is born with a
// Learnings chapter that its every wake or call build reads. The owner, e-25438b: "Before and after, and then the thing has learned."
const milestone = { title: "Kernel", repo: "infra", path: "docs/spines/kernel.md", owner: "Sam" };
const newborn = { name: "Brand New Persona", remit: "Do the job.", skills: [] as string[], mayWrite: false };
const clinic: Clinic = {
  slug: "north",
  clinic: "North Dental",
  city: "Springfield",
  madeUp: true,
  receptionist: "Sam",
  lang: "en",
  hours: { lunes: ["09:00-17:00"] },
  services: [{ name: "Check-up", price: "50 euros", minutes: 30 }],
};

let dir: string;
const write = (agent: string, ...lines: string[]) =>
  fs.writeFileSync(path.join(dir, `${agent}.md`), birthText(agent, agent, "persona", "2026-12-03") + lines.join("\n") + "\n");

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "learnings-"));
  process.env.CONSOLE_LEARNINGS_DIR = dir;
});
afterEach(() => {
  delete process.env.CONSOLE_LEARNINGS_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("a persona is born with a Learnings chapter", () => {
  it("a new persona's first wake prompt already holds the chapter, empty, with where to write", () => {
    const p = buildWakePrompt(newborn, milestone);
    expect(p).toContain("## Your Learnings (a chapter you were born with)");
    expect(p).toContain("`docs/learnings/agents/brand-new-persona.md`");
    expect(p).toContain("- None yet.");
    expect(p).toContain("scripts/learnings.py add brand-new-persona");
  });

  it("before and after: a learning written is in the next wake's prompt", () => {
    const before = buildWakePrompt(newborn, milestone);
    expect(before).not.toContain("Ask the clinic before you promise a Friday");
    write("brand-new-persona", "- 2026-12-03 · Ask the clinic before you promise a Friday · from E907-S3");
    const after = buildWakePrompt(newborn, milestone);
    expect(after).toContain("- 2026-12-03 · Ask the clinic before you promise a Friday (from E907-S3)");
    expect(after).not.toContain("- None yet.");
  });

  it("each world's persona has its own chapter; the newest twelve ride in the prompt", () => {
    expect(personaAgent("Delivery Manager")).toBe("delivery-manager");
    expect(personaAgent("Delivery Manager", "social", "home")).toBe("social-delivery-manager");
    write("many", ...Array.from({ length: 15 }, (_, i) => `- 2026-12-${String(i + 1).padStart(2, "0")} · lesson ${i + 1}`));
    const p = buildWakePrompt({ ...newborn, learnings: readLearnings("many") }, milestone);
    expect(p).toContain("lesson 15");
    expect(p).not.toContain("lesson 3\n");
    expect(p).toContain("(3 older in the file.)");
  });
});

describe("a voice agent is born with a Learnings chapter", () => {
  it("before and after: the receptionist's build carries a line written to her chapter, and the build changes", () => {
    const before = clinicAgentSpec(clinic);
    expect(before.prompt()).not.toContain("Maria prefers Fridays at 4 pm");
    write(voiceAgentSlug("north", "reception"), "- 2026-12-03 · Maria prefers Fridays at 4 pm · from call conv_1, checked by the manager");
    const after = clinicAgentSpec(clinic);
    expect(after.prompt()).toContain("# What you learned (your Learnings, follow it on every call)\n- Maria prefers Fridays at 4 pm");
    // a changed spec is a new door: the next call's agent is brought in step (clinicDemo.ts door, specHash)
    expect(specHash(after)).not.toBe(specHash(before));
  });

  it("names its chapter after its record: <clinic>-receptionist, <clinic>-<role>", () => {
    expect(voiceAgentSlug("north", "reception")).toBe("north-receptionist");
    expect(voiceAgentSlug("epic-clinic", "ours")).toBe("epic-clinic-ours");
  });
});

describe("the Learnings tab", () => {
  it("lists the wheel's agents first, born or not, then every other chapter, newest line first", () => {
    write("delivery-manager", "- 2026-12-01 · old", "- 2026-12-03 · new · from E907-S3");
    write("north-receptionist", "- 2026-12-03 · Maria prefers Fridays");
    const v = wheelLearnings("one-engine", [{ agent: "delivery-manager", name: "Delivery Manager", kind: "persona" }, { agent: "senior-advisor", name: "Senior advisor", kind: "persona" }]);
    expect(v.agents.map((a) => [a.agent, a.onWheel, a.born])).toEqual([
      ["delivery-manager", true, true],
      ["senior-advisor", true, false],
      ["north-receptionist", false, true],
    ]);
    expect(v.agents[0].lines[0].text).toBe("new");
    expect(v.agents[2].kind).toBe("voice");
    expect(v.lines).toBe(3);
  });

  it("parses only learning lines", () => {
    expect(parseLearnings("# x\n- 2026-12-03 · a · from b\n- not a learning\n- 2026-12-03T05:00:00Z · c")).toEqual([
      { at: "2026-12-03", text: "a", from: "b" },
      { at: "2026-12-03T05:00:00Z", text: "c", from: "" },
    ]);
  });
});

describe("where the chapter is read from", () => {
  it("the app's own home checkout, set once at start (the console and the clinic server each hand theirs)", async () => {
    const { useLearningsHome, learningsDir } = await import("../src/learnings.js");
    delete process.env.CONSOLE_LEARNINGS_DIR;
    useLearningsHome(() => "/repos/main");
    expect(learningsDir()).toBe("/repos/main/docs/learnings/agents");
  });
});
