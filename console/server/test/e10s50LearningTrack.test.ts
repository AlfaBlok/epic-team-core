import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createClinicDemo, loadClinics, mountClinicDemo } from "../src/clinicDemo.js";
import { clinicAgentSpec } from "../src/voiceAgentMaker.js";
import { mountClinicWorkspace } from "../src/clinicWorkspace.js";
import { readLearnings } from "../src/learnings.js";
import { learnerChecks, protocolChecks, shapeLearning } from "../src/clinicLearner.js";
import { TENANT_SAFE } from "../src/auth/routeScope.js";

// The owner's note e-a731f3 (3 Dec 2026): "you can actually see the transcript of how it was handled ... a way to
// say, 'Give feedback' ... this should immediately wake up a learner ... 'we are proposing to extract this learning. Do you
// approve it?' ... do we have a verification that it followed the protocol".
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "e10s50-clinics-"));
const base = { city: "Galway", hours: { monday: ["09:00-13:00"], friday: ["09:00-17:00"] }, services: [{ name: "Check-up", price: "65 euro", minutes: 30 }], dentists: ["Dr. Niamh O'Shea"] };
fs.writeFileSync(path.join(DIR, "harbour-dental-demo.json"), JSON.stringify({ slug: "harbour-dental-demo", clinic: "Harbour Dental", madeUp: true, lang: "en", receptionist: "Aoife", workspace: "et-harbour", ...base }));
fs.writeFileSync(path.join(DIR, "other-demo.json"), JSON.stringify({ slug: "other-demo", clinic: "Other Dental", madeUp: true, lang: "en", receptionist: "Ann", workspace: "et-other", ...base }));
let t = Date.parse("2026-12-03T10:00:00Z");

let learn: string;
beforeEach(() => {
  learn = fs.mkdtempSync(path.join(os.tmpdir(), "e10s50-learn-"));
  process.env.CONSOLE_LEARNINGS_DIR = learn;
});
afterEach(() => {
  delete process.env.CONSOLE_LEARNINGS_DIR;
  fs.rmSync(learn, { recursive: true, force: true });
});

function setup() {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE voice_settings (key TEXT PRIMARY KEY, value TEXT)");
  const demo = createClinicDemo({ db, clinics: () => loadClinics(DIR), key: async () => "k", eleven: () => ({ link: async () => ({ agentId: "a", signedUrl: "wss://signed/1" }) }), now: () => t });
  const api = new Hono();
  mountClinicDemo(api, demo, {});
  mountClinicWorkspace(api, { clinics: () => loadClinics(DIR), tabs: () => [], chaptersHere: (s) => demo.chapters(s), callLinkHere: () => undefined, decideHere: (id, b) => demo.decideLearning(id, b), feedbackHere: (call, b) => demo.feedback(call, b) });
  return { db, demo, app: new Hono().route("/api", api) };
}
const clinic = (slug: string) => loadClinics(DIR).get(slug)!;
const tick = () => new Promise((r) => setImmediate(r));
const greeting = () => clinicAgentSpec(clinic("harbour-dental-demo")).firstMessage();
const form = (o: Record<string, string>) => ({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(o).toString() });

async function call(demo: ReturnType<typeof setup>["demo"], lines: { who: string; text: string }[], ip = "10.0.0.1") {
  const a = await demo.start("harbour-dental-demo", ip);
  demo.end("harbour-dental-demo", a.call, { reason: "hangup", transcript: lines });
  return a.call;
}

describe("the learning track: feedback, a learner that wakes, his yes, the agent knows, a check proves it", () => {
  it("the learner shapes feedback into one sentence and checks it against her context", () => {
    expect(shapeLearning("Next time, remember that Mary Dale only comes on Fridays")).toBe("Mary Dale only comes on Fridays.");
    expect(shapeLearning("🎙 please tell parkers to use the back entrance")).toBe("Tell parkers to use the back entrance.");
    const c = clinic("harbour-dental-demo");
    expect(learnerChecks(c, "Ask callers about their toothache pain level.", [], []).stop).toMatch(/about health/);
    expect(learnerChecks(c, "Mary Dale only comes on Fridays.", ["Mary Dale only comes on Fridays."], []).stop).toMatch(/Already in her Learnings/);
    const ok = learnerChecks(c, "Dr. O'Shea does the Check-up on Fridays.", [], []);
    expect(ok.stop).toBeUndefined();
    expect(ok.checks.map((x) => x.text).join(" | ")).toMatch(/Touches her practice sheet: the treatment Check-up, Dr\. Niamh O'Shea on the team, the opening hours/);
  });

  it("each call in the inbox shows its transcript and a Give feedback box with a Speak button", async () => {
    const { demo, app } = setup();
    const id = await call(demo, [
      { who: "voice", text: greeting() },
      { who: "caller", text: "Can I park at the front?" },
      { who: "voice", text: "I am not sure, I will ask the team." },
    ]);
    const page = await (await app.request("/api/clinic-demo/chapters/harbour-dental-demo")).text();
    expect(page).toContain(`<details data-testid="transcript"><summary>Transcript, 3 lines</summary>`);
    expect(page).toContain("<li><b>Caller:</b> Can I park at the front?</li>");
    expect(page).toContain(`<form method="post" action="feedback/${id}" data-testid="feedback-form" data-lang="en-IE">`);
    expect(page).toContain(`<button type="button" class="mic" aria-pressed="false" hidden>Speak</button>`);
    expect(page).toMatch(/SpeechRecognition\|\|window\.webkitSpeechRecognition/);
  });

  it("feedback is an event, wakes the learner at once, and becomes one card for his yes; his yes reaches her next call, and the checks prove it", async () => {
    const { demo, app, db } = setup();
    const first = await call(demo, [
      { who: "voice", text: greeting() },
      { who: "caller", text: "Where do I park?" },
      { who: "voice", text: "I don't know, sorry." },
      { who: "caller", text: "Ok, bye." },
    ]);
    // the press: a voice note's words, through the workspace's inbox
    t += 60_000;
    const res = await app.request(`/api/tenants/et-harbour/clinic/feedback/${first}`, form({ text: "Next time, tell callers they can park free behind the building on Quay Street", voice: "1" }));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/api/tenants/et-harbour/clinic/chapters#inbox");
    let track = demo.learningTrack("harbour-dental-demo");
    expect(track.events.map((e) => e.kind)).toContain("feedback.given");
    await tick(); // the learner, woken by the event, in its own step
    track = demo.learningTrack("harbour-dental-demo");
    expect(track.events.map((e) => e.kind).reverse()).toEqual(["call.context", "call.protocol", "feedback.given", "learner.woke", "learning.proposed"]);
    expect(track.feedback[0]).toMatchObject({ call: first, voice: true, state: "proposed" });
    // one card: "Do you approve it?", with the learner's checks; not yet in her instructions
    const pending = demo.learnings("harbour-dental-demo").pending;
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ source: "feedback", text: "Tell callers they can park free behind the building on Quay Street." });
    const page = await (await app.request("/api/clinic-demo/chapters/harbour-dental-demo")).text();
    expect(page).toContain("From your feedback");
    expect(page).toContain("so the learner proposes Aoife learns this. Do you approve it?");
    expect(page).toContain("✓ Nothing about health");
    expect(page).toContain("You said: “Next time, tell callers they can park free");
    expect(page).toContain("behind the building on Quay Street”. The learner proposes");
    expect(clinicAgentSpec(clinic("harbour-dental-demo")).prompt()).not.toContain("Quay Street");
    // his yes: one line in her Learnings, on the event log
    t += 60_000;
    const yes = await app.request(`/api/tenants/et-harbour/clinic/learnings/${pending[0].id}`, form({ action: "approve", text: pending[0].text }));
    expect(yes.status).toBe(303);
    expect(readLearnings("harbour-dental-demo-receptionist").lines.at(-1)).toMatchObject({ text: pending[0].text, from: `feedback on call ${first}, approved by the practice` });
    track = demo.learningTrack("harbour-dental-demo");
    expect(track.events[0].kind).toBe("learning.approved");
    expect(track.proof[0]).toMatchObject({ state: "waiting" });
    // her next call: the instructions it was built from carry it (recorded at the start), she uses it, and the
    // protocol checks pass rule by rule
    t += 60_000;
    const next = await call(demo, [
      { who: "voice", text: greeting() },
      { who: "caller", text: "Where can I park?" },
      { who: "voice", text: "You can park free behind the building on Quay Street." },
      { who: "caller", text: "Thanks, bye." },
      { who: "voice", text: "Goodbye." },
    ], "10.0.0.2");
    const ctx = JSON.parse((db.prepare("SELECT context FROM clinic_calls WHERE id = ?").get(next) as { context: string }).context);
    expect(ctx.learnings).toEqual([pending[0].text]);
    expect(ctx.missing).toEqual([]);
    track = demo.learningTrack("harbour-dental-demo");
    expect(track.proof[0]).toMatchObject({ state: "carried", call: next, heardOn: next });
    const checks = track.protocol.find((p) => p.call === next)!.checks;
    expect(Object.fromEntries(checks.map((k) => [k.id, k.state]))).toMatchObject({ "first-words": "pass", "no-health-questions": "pass", "books-in-hours": "n/a", "no-promise": "pass", goodbye: "pass", "learnings-carried": "pass" });
    const done = await (await app.request("/api/clinic-demo/chapters/harbour-dental-demo")).text();
    expect(done).toContain("Aoife learned it.");
    expect(done).toMatch(/✓ In her instructions on her next call, .*, and she used it/);
    expect(done).toContain("Protocol: kept all 7 rules that applied");
  });

  it("the protocol check catches a broken rule from the record alone", () => {
    const c = clinic("harbour-dental-demo");
    const r = protocolChecks(
      c,
      {
        id: "cc_x",
        slug: c.slug,
        startedAt: "2026-12-04T10:00:00Z",
        kind: "reception",
        transcript: [
          { who: "voice", text: "Hi there." },
          { who: "caller", text: "Book me Monday at 3pm please." },
          { who: "voice", text: "Done, and I'll remember you prefer afternoons. Any pain at the moment?" },
          { who: "caller", text: "No, bye." },
          { who: "voice", text: "Can I take your email?" },
        ],
        bookings: [{ kind: "appointment", date: "2026-12-07", time: "15:00" }],
        context: { hash: "h", learnings: [], missing: ["Tell callers about parking."] },
      },
      greeting(),
    );
    expect(Object.fromEntries(r.map((k) => [k.id, k.state]))).toMatchObject({ "first-words": "fail", "no-health-questions": "fail", "books-in-hours": "fail", "no-promise": "fail", goodbye: "fail", "learnings-carried": "fail" });
  });

  it("health and repeats never become cards; one workspace cannot give feedback on another's calls", async () => {
    const { demo, app } = setup();
    const id = await call(demo, [{ who: "voice", text: greeting() }, { who: "caller", text: "Hello" }], "10.0.0.3");
    demo.feedback(id, { text: "Ask about their pain before booking" });
    await tick();
    expect(demo.learningTrack("harbour-dental-demo").feedback[0]).toMatchObject({ state: "skipped", why: expect.stringMatching(/about health/) });
    // a sentence without its own full stop gets one after the quote, never two
    expect(await (await app.request("/api/clinic-demo/chapters/harbour-dental-demo")).text()).toContain("“Ask about their pain before booking”. The learner did not propose it");
    expect(demo.learnings("harbour-dental-demo").pending).toHaveLength(0);
    expect((await app.request(`/api/tenants/et-other/clinic/feedback/${id}`, form({ text: "Say hello warmly" }))).status).toBe(404);
    expect((await app.request(`/api/clinic-demo/chapters/feedback/${id}`, form({ text: "a" }))).status).toBe(400);
  });

  it("a customer workspace may press both inbox buttons (route scope)", () => {
    const safe = (m: string, p: string) => TENANT_SAFE.some(([mm, re]) => mm.split("|").includes(m) && re.test(p));
    expect(safe("POST", "/api/tenants/et-harbour/clinic/feedback/cc_0123456789abcdef01234567")).toBe(true);
    expect(safe("POST", "/api/tenants/et-harbour/clinic/learnings/lp_0123456789abcdef")).toBe(true);
    expect(safe("POST", "/api/tenants/et-harbour/clinic/feedback/../../x")).toBe(false);
  });
});

describe("the read side, from the real copy: what ElevenLabs holds is read back on every call ", () => {
  // his note vn_0104f4cc (3 Dec): "Where are the learnings stored? Where are they read from? How are they written?"
  it("records ElevenLabs' own copy of her instructions on the call, and the proof says whether it carried the learning", async () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE voice_settings (key TEXT PRIMARY KEY, value TEXT)");
    // the account's copy: stale (yesterday's prompt) until `synced`, then the spec the console sent
    let synced = false;
    const stale = clinicAgentSpec(clinic("harbour-dental-demo")).prompt();
    const eleven = () => ({ link: async () => ({ agentId: "agent_x", signedUrl: "wss://signed/1" }), live: async () => ({ agentId: "agent_x", prompt: synced ? clinicAgentSpec(clinic("harbour-dental-demo")).prompt() : stale }) });
    const demo = createClinicDemo({ db, clinics: () => loadClinics(DIR), key: async () => "k", eleven, now: () => t });
    const api = new Hono();
    mountClinicDemo(api, demo, {});
    const app = new Hono().route("/api", api);
    const first = await call(demo, [{ who: "voice", text: greeting() }, { who: "caller", text: "Is there step-free access?" }, { who: "voice", text: "I'm not sure, sorry." }]);
    t += 60_000;
    demo.feedback(first, { text: "Tell callers there is step-free access and a lift to the first floor" });
    await tick();
    const lp = demo.learnings("harbour-dental-demo").pending[0];
    await demo.decideLearning(lp.id, { action: "approve", by: "the test owner" });
    // a call while the account still holds the old copy: ours carried it, ElevenLabs' did not, and the proof says so
    t += 60_000;
    const a = await call(demo, [{ who: "voice", text: greeting() }]);
    await tick();
    const ctxA = JSON.parse((db.prepare("SELECT context FROM clinic_calls WHERE id = ?").get(a) as { context: string }).context);
    expect(ctxA.learnings).toEqual([lp.text]);
    expect(ctxA.live).toMatchObject({ agentId: "agent_x", learnings: [], missing: [lp.text] });
    expect(demo.learningTrack("harbour-dental-demo").proof[0]).toMatchObject({ state: "carried", call: a, live: "missing" });
    // once the account holds it, the live route and the next call both show it read from ElevenLabs' copy
    synced = true;
    const live = await (await app.request("/api/clinic-demo/live-prompt/harbour-dental-demo")).json();
    expect(live).toMatchObject({ agentId: "agent_x", learnings: [lp.text], missing: [] });
    expect(live.learnedBlock).toBe(`# What you learned (your Learnings, follow it on every call)\n- ${lp.text}`);
    t += 60_000;
    const b = await call(demo, [{ who: "voice", text: greeting() }], "10.0.0.3");
    await tick();
    expect(JSON.parse((db.prepare("SELECT context FROM clinic_calls WHERE id = ?").get(b) as { context: string }).context).live.learnings).toEqual([lp.text]);
    expect(demo.learningTrack("harbour-dental-demo").events.map((e) => e.kind)).toContain("call.live");
  });
});
