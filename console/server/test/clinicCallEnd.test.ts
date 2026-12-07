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

// web calls opened and never connected nor closed (4 in a week: the missed calls). A session that hangs while
// connecting is ended by the page after CONNECT_MS and the call closed as failed; the late session is ended too.
it("a line that never comes up is ended after the connect wait and the call closed as failed", async () => {
  const src = js(callScript("sonrisa-demo", "/calls", ["free_slots"], "Ana"))[0].replace(/const CONNECT_MS = \d+;/, "const CONNECT_MS = 40;").replace(/import\(("[^"]*")\)/, "__imp($1)");
  const el = () => ({ textContent: "", style: {} as any, disabled: false, hidden: false, onclick: null as any, classList: { toggle() {}, contains: () => false }, querySelector: () => ({ href: "" }), append() {}, children: [] });
  const els: Record<string, any> = { call: el(), hang: el(), status: el(), lines: el(), trace: el() };
  const beacons: { url: string; body: any }[] = [];
  let late: (v: any) => void = () => {};
  let ended = 0;
  const Conversation = { startSession: () => new Promise((ok) => (late = ok)) };
  const ctx = vm.createContext({
    document: { getElementById: (id: string) => els[id] ?? null, querySelectorAll: () => [], createElement: el },
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) }, sendBeacon: (url: string, b: string) => (beacons.push({ url, body: JSON.parse(b) }), true) },
    fetch: async () => ({ ok: true, json: async () => ({ call: "cc_hang", signedUrl: "wss://signed" }) }),
    location: { search: "", href: "https://clinic.example.test/clinics/sonrisa-demo" },
    URLSearchParams, URL, setTimeout, clearTimeout, setInterval, clearInterval, JSON, Object, Math, String, Date, Promise,
    addEventListener() {},
    __imp: async () => ({ Conversation }),
  });
  new vm.Script(src).runInContext(ctx);
  await new Promise((ok) => setTimeout(ok, 10));
  els.call.onclick();
  await new Promise((ok) => setTimeout(ok, 120));
  expect(beacons).toHaveLength(1);
  expect(beacons[0].url).toMatch(/\/calls\/cc_hang\/end$/);
  expect(beacons[0].body.reason).toMatch(/^failed: no line in/);
  expect(els.status.textContent).toMatch(/no se abrió/);
  expect(els.call.disabled).toBe(false);
  // the session comes up after all: ended at once, and the call is not closed twice
  late({ endSession: async () => void ended++, getId: () => "conv_late" });
  await new Promise((ok) => setTimeout(ok, 10));
  expect(ended).toBe(1);
  expect(beacons).toHaveLength(1);
});
