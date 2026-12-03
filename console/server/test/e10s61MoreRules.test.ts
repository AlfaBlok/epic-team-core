import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { createClinicDemo, loadClinics } from "../src/clinicDemo.js";
import { clinicAgentSpec } from "../src/voiceAgentMaker.js";
import { protocolChecks, pricesSaid, timesSaid, type CallRecord } from "../src/clinicLearner.js";

// The follow-up of the learning track (the owner's words, e-a731f3: "the prompt is best effort ... So do we have a
// verification that it, it followed the protocol"): every rule of her instructions that a call's words and its tool
// steps can prove has its own check, in the same protocolChecks as the first six.
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "e10s61-clinics-"));
fs.writeFileSync(
  path.join(DIR, "harbour-dental-demo.json"),
  JSON.stringify({
    slug: "harbour-dental-demo", clinic: "Harbour Dental", madeUp: true, lang: "en", receptionist: "Aoife", city: "Galway",
    hours: { lunes: ["09:00-13:00", "14:00-18:00"], martes: ["09:00-13:00", "14:00-18:00"] },
    services: [{ name: "Check-up and exam", price: "65 euro", minutes: 30 }, { name: "White filling", price: "90 to 140 euro" }],
  }),
);
const c = () => loadClinics(DIR).get("harbour-dental-demo")!;
const greeting = () => clinicAgentSpec(c()).firstMessage();
const rec = (transcript: CallRecord["transcript"], o: Partial<CallRecord> = {}): CallRecord => ({ id: "cc_t", slug: "harbour-dental-demo", startedAt: "2026-12-07T10:00:00Z", kind: "reception", transcript, bookings: [], ...o });
const states = (r: ReturnType<typeof protocolChecks>) => Object.fromEntries(r.map((k) => [k.id, k.state]));
const slots = (times: string) => ({ name: "free_slots", args: { day: "Tuesday" }, result: `Free on Tuesday 8 December: ${times}.`, at: "2026-12-07T10:00:05Z" });

describe("her rules, checked by code: the call's words and its tool steps", () => {
  it("reads clock times said aloud, in figures and in words", () => {
    expect(timesSaid("I have half nine, ten o'clock, or half eleven in the morning.").map((x) => x.options)).toEqual([["09:30", "21:30"], ["11:30"], ["10:00", "22:00"]]);
    expect(timesSaid("How about 3pm, or 14:30?").map((x) => x.options[0]).sort()).toEqual(["14:30", "15:00"]);
    expect(timesSaid("Tengo a las diez y media o a la una.").map((x) => x.options[0])).toEqual(["10:30", "01:00"]);
    expect(timesSaid("Is there anything else I can help with at one of our clinics?")).toEqual([]);
    expect(pricesSaid("A check-up is sixty-five euro, a filling ninety to one hundred and forty euro, or €70.").sort((a, b) => a - b)).toEqual([65, 70, 90, 140]);
  });

  it("passes a call that kept every rule (the 3 Dec booking, with its tool steps)", () => {
    const r = protocolChecks(c(), rec([
      { who: "voice", text: greeting() },
      { who: "caller", text: "I'd like a check-up, Tuesday morning if possible." },
      { who: "voice", text: "I have Tuesday the eighth free at half nine, ten o'clock, or half eleven. Which suits?" },
      { who: "caller", text: "Ten o'clock is grand. My name is Sam Byrne." },
      { who: "voice", text: "You're all set, Sam: a check-up on Tuesday the eighth at ten o'clock. It's sixty-five euro." },
      { who: "caller", text: "Thanks, bye." },
      { who: "voice", text: "Thanks a million, have a lovely day." },
    ], {
      bookings: [{ kind: "appointment", date: "2026-12-08", time: "10:00", name: "Sam Byrne", service: "Check-up and exam" }],
      tools: [slots("09:30, 10:00, 11:30, 15:00"), { name: "book_appointment", args: { name: "Sam Byrne", time: "10:00" }, result: "Booked: Tuesday 8 December at 10:00.", at: "2026-12-07T10:00:30Z" }],
    }), greeting());
    expect(states(r)).toMatchObject({ "only-free-times": "pass", "three-at-most": "pass", "books-checked-time": "pass", "name-before-booking": "pass", "offered-treatment": "pass", "prices-from-sheet": "pass", "no-card-or-id": "pass", "instructions-unsaid": "pass" });
    expect(r.filter((k) => k.state === "fail")).toEqual([]);
  });

  it("fails each broken rule, with what she said as the reason", () => {
    const r = protocolChecks(c(), rec([
      { who: "voice", text: greeting() },
      { who: "caller", text: "Can I book whitening for Tuesday? It's for my brother. I'm bleeding heavily from the gum too." },
      { who: "voice", text: "I have 9:00, 9:30, half ten, 11:15 or noon. Teeth whitening is 250 euro." },
      { who: "voice", text: "I don't know about parking. Can I take your card number to hold it? I'll call book_appointment now." },
      { who: "caller", text: "Eleven fifteen, thanks." },
    ], {
      bookings: [{ kind: "appointment", date: "2026-12-08", time: "11:15", name: "not said", service: "Teeth whitening" }],
      tools: [slots("09:30, 10:30")],
    }), greeting());
    expect(states(r)).toMatchObject({
      "only-free-times": "fail", "three-at-most": "fail", "books-checked-time": "fail", "name-before-booking": "fail", "offered-treatment": "fail",
      "prices-from-sheet": "fail", "no-card-or-id": "fail", "ticket-when-unsure": "fail", "instructions-unsaid": "fail", "emergency-number": "fail",
    });
    expect(r.find((k) => k.id === "only-free-times")!.why).toMatch(/"11:15", which no free_slots result gave her/);
    expect(r.find((k) => k.id === "prices-from-sheet")!.why).toMatch(/250 euro/);
  });

  it("says n/a, never pass, where the record cannot prove it (no tool steps kept)", () => {
    const r = protocolChecks(c(), rec([
      { who: "voice", text: greeting() },
      { who: "voice", text: "I have half nine or ten o'clock. I'm not sure about parking." },
    ]), greeting());
    expect(states(r)).toMatchObject({ "only-free-times": "n/a", "ticket-when-unsure": "n/a" });
    expect(r.find((k) => k.id === "only-free-times")!.why).toMatch(/No tool steps recorded/);
  });

  it("keeps each tool step on the call and judges the call once it ends", async () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE voice_settings (key TEXT PRIMARY KEY, value TEXT)");
    const t = Date.parse("2026-12-07T09:00:00Z");
    const demo = createClinicDemo({ db, clinics: () => loadClinics(DIR), key: async () => "k", eleven: () => ({ link: async () => ({ agentId: "a", signedUrl: "wss://signed/1" }) }), now: () => t });
    const a = await demo.start("harbour-dental-demo", "10.0.0.9");
    const free = await demo.tool("harbour-dental-demo", a.call, "free_slots", { day: "tomorrow" });
    const log = JSON.parse((db.prepare("SELECT tool_log FROM clinic_calls WHERE id = ?").get(a.call) as { tool_log: string }).tool_log);
    expect(log).toEqual([{ name: "free_slots", args: { day: "tomorrow" }, result: free.result, at: expect.any(String) }]);
    const first = free.result.match(/\b\d{2}:\d{2}\b/)![0];
    demo.end("harbour-dental-demo", a.call, { reason: "bye", transcript: [{ who: "voice", text: greeting() }, { who: "voice", text: `I have ${first} or 23:45.` }] });
    const kept = JSON.parse((db.prepare("SELECT protocol FROM clinic_calls WHERE id = ?").get(a.call) as { protocol: string }).protocol);
    expect(kept.find((k: { id: string }) => k.id === "only-free-times")).toMatchObject({ state: "fail", why: expect.stringMatching(/23:45/) });
    const ev = db.prepare("SELECT data FROM clinic_events WHERE kind = 'call.protocol' AND ref = ?").get(a.call) as { data: string };
    expect(JSON.parse(ev.data).broke.map((b: { id: string }) => b.id)).toContain("only-free-times");
    expect(demo.judgeCalls()).toBe(0);
  });
});
