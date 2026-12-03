import { it, expect } from "vitest";
import { callScript } from "../src/clinicDemo.js";
import { twoSidedPage } from "../src/clinicBoss.js";
import vm from "node:vm";
const js = (html: string) => [...html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const check = (src: string) => { new vm.Script(src); };
// a call the server opened is closed even when its line never came up (failed: why) or the page closes
// while it connects (left); both pages still parse as scripts
it("call pages close a call whose line never came up, and parse", () => {
  const a = js(callScript("sonrisa-demo", "/calls", ["free_slots"], "Ana"));
  expect(a.length).toBeGreaterThan(0);
  for (const s of a) { expect(s).toContain("finish((\"failed: \""); check(s); }
  const c = { slug: "cork-a", clinic: "Cork A", receptionist: "Aoife", boss: { owner: "Ann", inbox: [], today: [], objectives: [] } } as any;
  const b = js(twoSidedPage(c, {}, "a".repeat(24)));
  expect(b.length).toBeGreaterThan(0);
  for (const s of b) { expect(s).toContain("endCall("); check(s); }
});
