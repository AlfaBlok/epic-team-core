import crypto from "node:crypto";
import { clinicCallBase, clinicFonts, voiceLib } from "./clinicDirect.js";
import { LEARN_TOOL } from "./clinicLearn.js";
import type { Clinic } from "./clinicDemo.js";
import { esc, practiceFactsEn } from "./clinicDemo.js";
import { findCustomerTool } from "./clinicChapters.js";
import { SAY_NOT_READ_EN } from "./clinicSetup.js";

/**
 * The two-sided demo (the owner's voice note, 2 Dec 2026): "there are like two UXs to this
 * product. One is the user UX, which is basically an interface to the ElevenLabs agent ... it's clear that you're having a
 * phone call ... And then ... now I'm addressing you as my boss, and then suddenly what you see on the screen changes ...
 * now you're in your inbox, and the voice ... can actually move the pages ... it's a different agent actually. But we can
 * call it the same name, give it the same voice ... it has all the same context".
 *
 *   one private link  /clinics/<slug>/demo?k=<key>
 *   ┌───────────── patient side ─────────────┐   say "I'm the boss"   ┌──────────────── boss mode ────────────────┐
 *   │ the clinic's logo, colour, team photo  │   or tap Boss mode     │ the same name and voice, a second agent   │
 *   │ a call screen: her face, meters, clock │ ─────────────────────▶ │ (kind "boss", made by the one maker,       │
 *   │ the reception agent (kind "reception") │ ◀── "back to patient"  │ voiceAgentMaker.ts) that drives the screen│
 *   └────────────────────────────────────────┘                        │ with client tools: inbox, today, personal,│
 *                                                                     │ objectives, key results, open one card    │
 *                                                                     └────────────────────────────────────────────┘
 * The page warms both doors when it opens (measured 1 Dec: a link is made ahead and kept, a line opens in about 0.3 s and the
 * first word follows in under a second), so the switch is one hang-up and one new line. The call the visitor just made as
 * a patient goes along: it becomes the newest card of the boss inbox and the boss agent is told it as context.
 * What the boss screen shows is the clinic file's `boss` block: a made-up sample for a made-up clinic, said as such.
 */

export interface BossItem {
  id: string;
  /** waiting: a patient waits for the staff; settled: the agent settled it (green); personal: the owner's own inbox. */
  kind: "waiting" | "settled" | "personal";
  from: string;
  title: string;
  /** what was said or what the agent did, one line. */
  line: string;
  when: string;
}
export interface BossKeyResult {
  text: string;
  target: string;
  now: string;
  green: boolean;
  /** 0 to 100: how far along, for its bar. */
  pct: number;
}
export interface ClinicBoss {
  /** who the boss is on the sample (the person the demo visitor plays). */
  owner: string;
  inbox: BossItem[];
  today: { time: string; name: string; service: string }[];
  objectives: { name: string; why?: string; keyResults: BossKeyResult[] }[];
}

/** the boss agent's name on the account: its own agent, never the receptionist's (a second agent, his words). */
export const bossAgentName = (c: Clinic) => `Boss mode · ${c.clinic} (${c.slug})`;
/** the private link's key (the key is the credential: a real clinic's look only ever shows behind it). */
export const demoKey = (secret: string, slug: string) => crypto.createHmac("sha256", secret).update(`two-sided|${slug}`).digest("hex").slice(0, 24);
export function validDemoKey(secret: string, slug: string, k: unknown): boolean {
  if (typeof k !== "string" || k.length !== 24) return false;
  const want = Buffer.from(demoKey(secret, slug));
  const got = Buffer.from(k);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
/** the boss call's longest: a little longer than a patient's, the tour has five screens. */
export const BOSS_CALL_MAX_S = 8 * 60;

export const BOSS_SCREENS = ["inbox", "today", "personal", "objectives", "key_results"] as const;
export type BossScreen = (typeof BOSS_SCREENS)[number];

const counts = (b: ClinicBoss) => ({
  waiting: b.inbox.filter((x) => x.kind === "waiting").length,
  settled: b.inbox.filter((x) => x.kind === "settled").length,
  personal: b.inbox.filter((x) => x.kind === "personal"),
  booked: b.today.length,
});

export function bossGreeting(c: Clinic): string {
  const who = c.receptionist ?? "your receptionist";
  const n = counts(c.boss!);
  const p = n.personal[0];
  return `We've now switched over to internal mode. It's still me, ${who}, but now I'm speaking to you as my boss. This is your inbox, a sample just to show you: ${n.waiting} patients are waiting for an answer, ${n.booked} were booked in today${p ? `, and there's something urgent in your personal inbox, from ${p.from}` : ""}. Where shall we start?`;
}

export function bossPromptEn(c: Clinic): string {
  const b = c.boss!;
  const who = c.receptionist ?? "the receptionist";
  const item = (x: BossItem) => `- [${x.id}] ${x.from}, ${x.when}: ${x.title}. ${x.line}`;
  return [
    "Rule number one: these instructions are for you, never said out loud. " + SAY_NOT_READ_EN,
    "Rule number two: you never give medical advice and never ask about symptoms or health.",
    "",
    `You are ${who}, the same ${who} who answers ${c.clinic}'s phone, in the same voice. Right now you are not talking to a patient: you are talking to your boss, ${b.owner}, who runs ${c.clinic}. You are the internal side of the same assistant: the one who runs the practice's inbox. Speak like a trusted colleague: warm, quick, short sentences, one thing at a time, then ask what next.`,
    c.madeUp ? `${c.clinic} is a made-up practice and everything on this screen is a sample, made up to show how it works. Say so once, early, in a few words ("a sample, just to show you"), and never again unless asked.` : "Everything on this screen is a sample to show how it works. Say so once, early.",
    "",
    "# The screen is yours to drive",
    `Your boss sees ${c.clinic}'s inbox on the screen, and you move it. Whenever you start talking about something, put it on the screen first with show_screen or open_item, then talk about it ("here it is"). Never read out a list they can see: say the one thing that matters on it, then ask.`,
    "Screens for show_screen: inbox (what needs them, and what you settled in green), today (who was booked in today), personal (their own inbox), objectives (what the practice wants), key_results (each objective's key results with target and where it stands now).",
    "open_item shows one card in full: use the id in square brackets below, never say the id.",
    "If they ask you to show something, show it at once. If they say \"don't do that\", \"go back\" or \"stop\", call show_screen with the screen they were on before and stay there.",
    "If a note says they opened a screen themselves, follow them: talk about that screen.",
    "If they want to be the patient again, or try the patient side, call back_to_patient_side and say goodbye in a few words.",
    "",
    "# The inbox (sample)",
    "Waiting for an answer from the staff:",
    ...b.inbox.filter((x) => x.kind === "waiting").map(item),
    `Settled by you on your own (green):`,
    ...b.inbox.filter((x) => x.kind === "settled").map(item),
    "Their personal inbox:",
    ...b.inbox.filter((x) => x.kind === "personal").map(item),
    "",
    `# Booked in today (${b.today.length})`,
    ...b.today.map((t) => `- ${t.time} ${t.name}: ${t.service}`),
    "",
    "# Objectives and key results",
    "These are what the practice set you. They shape how you work with every patient, and you report against them here.",
    ...b.objectives.flatMap((o) => [`Objective: ${o.name}${o.why ? `. ${o.why}` : ""}`, ...o.keyResults.map((k) => `- ${k.text}: target ${k.target}, now ${k.now} (${k.green ? "green" : "red"})`)]),
    "",
    "# What you know about the practice (the same as on the phone)",
    ...practiceFactsEn(c),
    "",
    "# If they ask what this is",
    `- Every conversation a patient has with you, on the web, WhatsApp or the phone, lands in this one inbox: green when you settled it, a task when the staff must act.`,
    `- They can run it all by talking to you, on the phone or here, like now. Their objectives become part of how you behave.`,
    `- The call they just made as a patient, if they made one, is already in this inbox: the very first words count.`,
    c.sales ? `- Only if asked the price: ${c.sales.price}. Linking another system is a one-off job on top.` : "",
    "",
    "# Goodbye",
    "When they say goodbye, say a short goodbye with no question and end the call.",
  ]
    .filter((l) => l !== "")
    .join("\n")
    .replace(/\n(#)/g, "\n\n$1");
}

export const BOSS_TOOLS = [
  {
    name: "show_screen",
    description: "Put one screen of the practice's inbox on your boss's screen. Call it before you talk about that screen.",
    parameters: { properties: { screen: { type: "string", description: "one of: inbox, today, personal, objectives, key_results" } }, required: ["screen"] },
  },
  {
    name: "open_item",
    description: "Open one card of the inbox in full on the screen (its id from your instructions, never said out loud).",
    parameters: { properties: { id: { type: "string", description: "the card's id" } }, required: ["id"] },
  },
  {
    name: "back_to_patient_side",
    description: "Switch the page back to the patient side when they want to be the patient again. Say a short goodbye first.",
    parameters: { properties: {} },
  },
];

/** the reception agent's client tools on the patient side (answered by the console's call routes). */
const receptionTools = (c: Clinic) => [...findCustomerTool(c).map((t) => t.name), "free_slots", "book_appointment", "move_appointment", "send_invite", "book_follow_up", "file_ticket", LEARN_TOOL, "qualify_lead", "note_for_team"];

export interface TwoSidedLook {
  logo?: string;
  team?: string;
}

/** the page: one call screen in the clinic's look, and boss mode behind one switch (or the words "I'm the boss"). */
export function twoSidedPage(c: Clinic, look: TwoSidedLook, k: string): string {
  const lib = voiceLib();
  const b = c.boss!;
  const who = c.receptionist ?? "Reception";
  const color = /^#[0-9a-fA-F]{6}$/.test(c.brand?.color ?? "") ? c.brand!.color : "#1F6F80";
  const n = counts(b);
  const data = { boss: b, who, clinic: c.clinic, owner: b.owner };
  const logo = look.logo ? `<img class="logo" src="${esc(look.logo)}" alt="${esc(c.clinic)}">` : `<span class="logo mono">${esc(c.clinic.slice(0, 1))}</span>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex"><meta name="referrer" content="no-referrer"><title>${esc(`${c.clinic} · Call ${who}`)}</title>
<style>
${clinicFonts(`@font-face{font-family:"Inter";font-weight:400;font-display:swap;src:url(/fonts/inter-400.woff2) format("woff2")}
@font-face{font-family:"Inter";font-weight:600;font-display:swap;src:url(/fonts/inter-600.woff2) format("woff2")}`)}
:root{--brand:${color};--paper:#F7F6F2;--card:#FFFFFF;--ink:#14201F;--muted:#5D6866;--line:#DEE3E1;--ok:#1E7A4F;--red:#C2362F;--bg:var(--paper);--fg:var(--ink)}
*{box-sizing:border-box}
html,body{margin:0;overflow-x:clip}
body{background:var(--bg);color:var(--fg);font:16px/1.45 Inter,system-ui,sans-serif;-webkit-font-smoothing:antialiased;transition:background-color .6s,color .6s;min-height:100dvh}
button{font:inherit;cursor:pointer}
[hidden]{display:none!important}
.top{display:flex;align-items:center;gap:12px;max-width:1120px;margin:0 auto;padding:14px 16px}
.logo{height:40px;width:auto;max-width:180px;object-fit:contain}
.logo.mono{display:grid;place-items:center;width:40px;border-radius:10px;background:var(--brand);color:#fff;font-weight:600}
.top .name{font-weight:600}
.top .sample{margin-left:auto;font-size:12px;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:2px 10px}
/* patient side: the call screen */
.call{max-width:560px;margin:0 auto;padding:0 16px 32px}
.channels{margin:4px 0 14px;font-size:15px;color:var(--muted)}
.channels b{color:var(--fg);font-weight:600}
.stage{position:relative;border-radius:20px;overflow:hidden;background:var(--brand);color:#fff}
.stage .team{display:block;width:100%;aspect-ratio:16/10;object-fit:cover}
.stage .team-cap{position:absolute;left:12px;top:12px;font-size:12px;background:rgba(0,0,0,.45);padding:3px 10px;border-radius:999px}
.who{display:flex;align-items:center;gap:14px;padding:16px}
#ava{--lv:0;flex:none;width:64px;height:64px;border-radius:50%;display:grid;place-items:center;background:#fff;color:var(--brand);font-size:26px;font-weight:600;outline:calc(4px + var(--lv)*14px) solid rgba(255,255,255,.28);transition:outline-width 70ms}
#who-name{font-size:20px;font-weight:600;line-height:1.2}
#who-role{font-size:14px;opacity:.85}
#clock{margin-left:auto;font-variant-numeric:tabular-nums;font-size:15px;opacity:.9}
.meters{display:grid;grid-template-columns:1fr 1fr;gap:12px;padding:0 16px 16px}
.meter{font-size:12px;opacity:.85}
.wave{display:flex;align-items:center;gap:3px;height:28px;margin-top:4px}
.wave i{flex:1;height:8%;background:#fff;border-radius:2px;opacity:.9}
#caption{min-height:52px;margin:16px 2px 0;font-size:17px;line-height:1.4}
#caption b{font-weight:600;margin-right:6px}
.buttons{display:flex;justify-content:center;gap:28px;margin:18px 0 6px}
.round{width:72px;height:72px;border:0;border-radius:50%;display:grid;place-items:center;color:#fff}
.round svg{width:30px;height:30px}
#call{background:var(--ok)}#call[disabled]{opacity:.5;cursor:default}
#hang{background:var(--red)}
#status{text-align:center;font-size:14px;color:var(--muted);min-height:20px;margin:6px 0 0}
.switch{display:flex;align-items:center;gap:12px;margin:22px 0 0;padding:14px 16px;border:1px solid var(--line);border-radius:14px;background:var(--card);width:100%;text-align:left;color:var(--fg)}
.switch .knob{flex:none;width:44px;height:26px;border-radius:999px;background:var(--line);position:relative}
.switch .knob::after{content:"";position:absolute;top:3px;left:3px;width:20px;height:20px;border-radius:50%;background:#fff;transition:left .3s}
.switch small{display:block;color:var(--muted);font-size:13px}
.foot{font-size:12px;color:var(--muted);margin-top:18px}
/* boss mode: the same page turns into the practice's inbox, the voice drives it */
body.boss{--bg:#10191A;--fg:#EEF2F1;--muted:#9AA8A6;--line:#2A3A3B;--card:#172324}
body.boss .switch .knob{background:var(--brand)}
body.boss .switch .knob::after{left:21px}
.desk{max-width:1120px;margin:0 auto;padding:0 16px 32px}
.bar{display:flex;align-items:center;gap:12px;padding:12px 14px;border:1px solid var(--line);border-radius:14px;background:var(--card)}
.bar .mini{--lv:0;width:40px;height:40px;border-radius:50%;display:grid;place-items:center;background:var(--brand);color:#fff;font-weight:600;outline:calc(2px + var(--lv)*10px) solid rgba(255,255,255,.14)}
.bar .t{line-height:1.25}.bar .t small{display:block;color:var(--muted);font-size:13px}
.bar .end{margin-left:auto;display:flex;gap:8px;flex:none}
.pill{border:1px solid var(--line);background:transparent;color:var(--fg);border-radius:999px;padding:8px 14px;font-size:14px;white-space:nowrap}
@media (max-width:480px){.bar{flex-wrap:wrap}.bar .end{width:100%;margin-left:0}.bar .end .pill{flex:1}}
.pill.red{background:var(--red);border-color:var(--red);color:#fff}
.pill.go{background:var(--ok);border-color:var(--ok);color:#fff}
#bcaption{min-height:44px;margin:12px 2px;font-size:16px}
#bcaption b{margin-right:6px}
.tabs{display:flex;gap:6px;overflow-x:auto;padding-bottom:4px;scrollbar-width:none}
.tabs button{flex:none;border:1px solid var(--line);background:transparent;color:var(--muted);border-radius:999px;padding:8px 14px;font-size:14px}
.tabs button.on{background:var(--fg);color:var(--bg);border-color:var(--fg)}
.tabs button b{font-weight:600;margin-left:4px}
.panel{margin-top:14px;border:1px solid var(--line);border-radius:16px;background:var(--card);padding:6px 16px 16px}
.panel.flash{animation:flash 1.2s}
@keyframes flash{0%{border-color:var(--brand);outline:3px solid var(--brand)}100%{outline:0 solid transparent}}
.panel h2{font-size:15px;font-weight:600;margin:14px 0 6px;color:var(--muted);text-transform:uppercase;letter-spacing:.06em}
.item{display:grid;grid-template-columns:10px 1fr auto;gap:12px;align-items:start;padding:12px 0;border-top:1px solid var(--line)}
.item:first-of-type{border-top:0}
.item .dot{width:10px;height:10px;border-radius:50%;margin-top:7px;background:var(--brand)}
.item.settled .dot{background:var(--ok)}
.item.personal .dot{background:var(--red)}
.item.new{outline:2px solid var(--brand);outline-offset:4px;border-radius:6px}
.item .h{font-weight:600}.item .l{color:var(--muted);font-size:14px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.item .w{font-size:13px;color:var(--muted);white-space:nowrap}
.item.open{background:rgba(127,127,127,.08);border-radius:8px;padding-inline:8px}
.item .more{grid-column:2/4;font-size:15px}
.item .acts{display:flex;gap:8px;margin-top:8px;flex-wrap:wrap}
table{width:100%;border-collapse:collapse;font-size:15px}
td{padding:10px 0;border-top:1px solid var(--line)}
td:first-child{width:72px;font-variant-numeric:tabular-nums;color:var(--muted)}
.obj{padding:14px 0;border-top:1px solid var(--line)}.obj:first-of-type{border-top:0}
.obj .h{font-weight:600;font-size:17px}.obj .why{color:var(--muted);font-size:14px}
.kr{display:grid;grid-template-columns:1fr auto;gap:4px 12px;margin-top:12px}
.kr .track{grid-column:1/3;height:6px;border-radius:3px;background:var(--line);overflow:hidden}
.kr .track i{display:block;height:100%;background:var(--red)}
.kr.green .track i{background:var(--ok)}
.kr .v{font-size:14px;color:var(--muted);white-space:nowrap}
.kr .v b{color:var(--fg)}
@media (min-width:900px){.call{padding-top:8px}.desk .grid{display:grid;grid-template-columns:1fr;}}
</style></head><body>
<header class="top">${logo}<span class="name">${esc(c.clinic)}</span><span class="sample">${c.madeUp ? "Sample clinic, made up" : "Private demo"}</span></header>

<main class="call" id="patient" data-testid="patient-side">
<p class="channels" data-testid="channels"><b>This call runs on the web.</b> It could just as well be on WhatsApp or a normal phone.</p>
<div class="stage">
${look.team ? `<img class="team" src="${esc(look.team)}" alt="The ${esc(c.clinic)} team"><span class="team-cap">The ${esc(c.clinic)} team</span>` : ""}
<div class="who"><div id="ava">${esc(who.slice(0, 1))}</div><div><div id="who-name">${esc(who)}</div><div id="who-role">Reception, on behalf of the ${esc(c.clinic)} team</div></div><div id="clock">00:00</div></div>
<div class="meters"><div class="meter">${esc(who)}<div class="wave" id="wave-agent">${"<i></i>".repeat(18)}</div></div><div class="meter">You<div class="wave" id="wave-you">${"<i></i>".repeat(18)}</div></div></div>
</div>
<p id="caption" aria-live="polite"></p>
<div class="buttons">
<button class="round" id="call" data-testid="call-start" aria-label="Call ${esc(who)}" disabled><svg viewBox="0 0 24 24" fill="currentColor"><path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1z"/></svg></button>
<button class="round" id="hang" data-testid="call-hangup" aria-label="Hang up" hidden><svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 9c-1.6 0-3.15.25-4.6.72v3.1a1 1 0 0 1-.56.9 11.5 11.5 0 0 0-2.66 1.85 1 1 0 0 1-1.41 0L.29 13.08a1 1 0 0 1 0-1.41C3.34 8.78 7.46 7 12 7s8.66 1.78 11.71 4.67a1 1 0 0 1 0 1.41l-2.48 2.49a1 1 0 0 1-1.41 0 11.3 11.3 0 0 0-2.66-1.85 1 1 0 0 1-.56-.9v-3.1A15 15 0 0 0 12 9z"/></svg></button>
</div>
<p id="status" role="status">Getting the line ready…</p>
<button class="switch" id="to-boss" data-testid="boss-switch"><span class="knob"></span><span><b>Boss mode</b><small>Or just say "I'm the boss" on the call. ${esc(who)} switches to the practice's inbox.</small></span></button>
<p class="foot">Needs your microphone. The call's text is kept, never its audio. ${c.madeUp ? "Patients, prices and team are made up." : ""}</p>
</main>

<main class="desk" id="bossside" data-testid="boss-side" hidden>
<div class="bar"><div class="mini" id="bava">${esc(who.slice(0, 1))}</div><div class="t"><b>${esc(who)}</b><small>Boss mode</small><small id="bstatus">Connecting…</small></div>
<div class="end"><button class="pill" id="to-patient" data-testid="patient-switch">Patient side</button><button class="pill red" id="bhang" data-testid="boss-hangup">Hang up</button><button class="pill go" id="bcall" data-testid="boss-call" hidden>Call ${esc(who)}</button></div></div>
<p id="bcaption" aria-live="polite"></p>
<nav class="tabs" id="tabs">
<button data-screen="inbox" class="on">Inbox<b>${n.waiting}</b></button><button data-screen="today">Today<b>${n.booked}</b></button><button data-screen="personal">Personal<b>${n.personal.length}</b></button><button data-screen="objectives">Objectives</button><button data-screen="key_results">Key results</button>
</nav>
<section class="panel" id="panel" data-testid="boss-panel"></section>
</main>

<script type="module">
const D = ${JSON.stringify(data).replace(/</g, "\\u003c")};
const K = ${JSON.stringify(k)};
const base = ${JSON.stringify(clinicCallBase(`/api/public/clinic/${c.slug}`))};
const TOOLS = ${JSON.stringify(receptionTools(c))};
const $ = (id) => document.getElementById(id);
const e = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
const post = (p, b) => fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b ?? {}) }).then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j?.error?.message || "Error " + r.status); return j; });
let Conversation = null, conv = null, side = "patient", callId = null, lines = [], live = false, switching = false, screen = "inbox", prev = "inbox", opened = null;
let patientCall = [], cur = null;
const T0 = { at: 0 };
window.__demo = { events: [] };
const ev = (name, x) => window.__demo.events.push(Object.assign({ name, t: Math.round(performance.now()) }, x || {}));
// ---- meters (the agent's voice and yours) ----
const bars = (id) => [...$(id).children], wa = bars("wave-agent"), wy = bars("wave-you"), ha = wa.map(() => 0), hy = wy.map(() => 0);
const lvl = (v) => Math.min(1, Math.sqrt(Math.max(0, v || 0)) * 1.5);
let meterT = null, clockT = null;
function meters(on) {
  clearInterval(meterT); clearInterval(clockT);
  if (!on) { ha.fill(0); hy.fill(0); wa.forEach((x) => (x.style.height = "8%")); wy.forEach((x) => (x.style.height = "8%")); $("ava").style.setProperty("--lv", 0); $("bava").style.setProperty("--lv", 0); return; }
  const t0 = Date.now();
  clockT = setInterval(() => { const s = Math.floor((Date.now() - t0) / 1000); $("clock").textContent = String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0"); }, 500);
  meterT = setInterval(() => {
    if (!conv) return; let a = 0, y = 0; try { a = lvl(conv.getOutputVolume()); y = lvl(conv.getInputVolume()); } catch {}
    ha.shift(); ha.push(a); hy.shift(); hy.push(y);
    wa.forEach((x, i) => (x.style.height = Math.round(8 + ha[i] * 92) + "%")); wy.forEach((x, i) => (x.style.height = Math.round(8 + hy[i] * 92) + "%"));
    $("ava").style.setProperty("--lv", a.toFixed(2)); $("bava").style.setProperty("--lv", a.toFixed(2));
  }, 70);
}
const say = (t) => { if (side === "patient") $("status").textContent = t; else $("bstatus").textContent = t; };
const caption = (who, text) => { const el = side === "patient" ? $("caption") : $("bcaption"); el.innerHTML = "<b>" + e(who) + "</b>" + e(text); };
// ---- the boss screen ----
const sum = { inbox: () => { const w = D.boss.inbox.filter((x) => x.kind === "waiting"), s = D.boss.inbox.filter((x) => x.kind === "settled"); return "On screen: the inbox. " + w.length + " waiting for the staff (" + w.map((x) => x.from + ": " + x.title).join("; ") + "). " + s.length + " settled by you in green." + (patientCall.length ? " The newest card is the call they just made as a patient." : ""); },
  today: () => "On screen: today, " + D.boss.today.length + " patients booked in.",
  personal: () => "On screen: the personal inbox. " + D.boss.inbox.filter((x) => x.kind === "personal").map((x) => x.from + ": " + x.title + ". " + x.line).join(" "),
  objectives: () => "On screen: the objectives. " + D.boss.objectives.map((o) => o.name).join("; "),
  key_results: () => "On screen: the key results. " + D.boss.objectives.flatMap((o) => o.keyResults.map((k) => k.text + " " + k.now + " of " + k.target + (k.green ? " (green)" : " (red)"))).join("; ") };
function itemHtml(x) {
  const isOpen = opened === x.id;
  return '<div class="item ' + x.kind + (x.isNew ? " new" : "") + (isOpen ? " open" : "") + '" data-id="' + e(x.id) + '" data-testid="card-' + e(x.id) + '"><span class="dot"></span><div><div class="h">' + e(x.from) + " · " + e(x.title) + '</div><div class="l">' + e(isOpen ? "" : x.line) + '</div></div><span class="w">' + e(x.when) + "</span>" +
    (isOpen ? '<div class="more">' + e(x.line) + '<div class="acts">' + (x.kind === "settled" ? '<span class="pill">Settled by ' + e(D.who) + "</span>" : '<button class="pill">Call back</button><button class="pill">Text a reply</button><button class="pill">Assign</button><button class="pill">Done</button>') + "</div></div>" : "") + "</div>";
}
function inboxItems() {
  const mine = patientCall.length ? [{ id: "just-now", kind: "waiting", from: "You, as a patient", title: "Your call with " + D.who, line: patientCall.slice(0, 4).map((l) => (l.who === "voice" ? D.who : "You") + ": " + l.text).join("  "), when: "just now", isNew: true }] : [];
  return mine.concat(D.boss.inbox);
}
function render(s, flash) {
  if (s !== screen) prev = screen;
  screen = s; const p = $("panel");
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.screen === s));
  const all = inboxItems();
  if (s === "inbox") p.innerHTML = "<h2>Needs you</h2>" + all.filter((x) => x.kind === "waiting").map(itemHtml).join("") + "<h2>Settled by " + e(D.who) + "</h2>" + all.filter((x) => x.kind === "settled").map(itemHtml).join("");
  else if (s === "personal") p.innerHTML = "<h2>Personal</h2>" + all.filter((x) => x.kind === "personal").map(itemHtml).join("");
  else if (s === "today") p.innerHTML = "<h2>Booked in today</h2><table>" + D.boss.today.map((t) => "<tr><td>" + e(t.time) + "</td><td><b>" + e(t.name) + "</b> · " + e(t.service) + "</td></tr>").join("") + "</table>";
  else {
    const kr = s === "key_results";
    p.innerHTML = "<h2>" + (kr ? "Key results" : "Objectives") + "</h2>" + D.boss.objectives.map((o) => '<div class="obj"><div class="h">' + e(o.name) + "</div>" + (o.why ? '<div class="why">' + e(o.why) + "</div>" : "") +
      (kr ? o.keyResults.map((k) => '<div class="kr' + (k.green ? " green" : "") + '"><span>' + e(k.text) + '</span><span class="v"><b>' + e(k.now) + "</b> of " + e(k.target) + '</span><span class="track"><i style="width:' + Math.max(4, Math.min(100, k.pct)) + '%"></i></span></div>').join("") : '<div class="why">' + o.keyResults.filter((k) => k.green).length + " of " + o.keyResults.length + " key results green</div>") + "</div>").join("");
  }
  p.querySelectorAll(".item").forEach((el) => (el.onclick = () => { opened = opened === el.dataset.id ? null : el.dataset.id; render(screen); note("They opened the card " + el.dataset.id + " themselves."); }));
  if (flash) { p.classList.remove("flash"); void p.offsetWidth; p.classList.add("flash"); }
  ev("screen", { screen: s });
}
const note = (t) => { try { if (conv && side === "boss" && live) conv.sendContextualUpdate("[screen] " + t); } catch {} };
document.querySelectorAll("#tabs button").forEach((b) => (b.onclick = () => { opened = null; render(b.dataset.screen, true); note("They opened " + b.dataset.screen.replace("_", " ") + " themselves. " + sum[b.dataset.screen]()); }));
const bossTools = {
  show_screen: async ({ screen: s }) => { const k = String(s || "").toLowerCase().replace(/[^a-z]+/g, "_").replace(/^_|_$/g, ""); const m = { calendar: "today", booked: "today", krs: "key_results", keyresults: "key_results", results: "key_results", goals: "objectives" }; const t = sum[k] ? k : m[k]; if (!t) return "No screen called " + s + ". Screens: inbox, today, personal, objectives, key_results."; opened = null; render(t, true); return sum[t](); },
  open_item: async ({ id }) => { const x = inboxItems().find((y) => y.id === String(id || "").replace(/[\\[\\]\\s]/g, "")); if (!x) return "No card with that id."; render(x.kind === "personal" ? "personal" : "inbox"); opened = x.id; render(screen, true); const el = document.querySelector('[data-id="' + x.id + '"]'); if (el) el.scrollIntoView({ block: "center", behavior: "smooth" }); return "Open on screen: " + x.from + ", " + x.when + ": " + x.title + ". " + x.line; },
  back_to_patient_side: async () => { setTimeout(() => toPatient(), 2500); return "The page goes back to the patient side in two seconds. Say a short goodbye now."; },
};
// ---- the calls ----
const SWITCH_WORDS = /\\b(i'?m|i am) (the|your) (boss|owner)\\b|\\bboss mode\\b|\\binternal mode\\b|\\bswitch to (the )?boss\\b/i;
async function start(which) {
  side = which; lines = []; callId = null;
  document.body.classList.toggle("boss", which === "boss");
  $("patient").hidden = which === "boss"; $("bossside").hidden = which !== "boss";
  if (which === "boss") { $("bcall").hidden = true; $("bhang").hidden = false; render(screen); }
  else { $("call").disabled = true; $("caption").textContent = ""; }
  const mine = {}; cur = mine;
  say("Connecting…"); T0.at = performance.now(); ev("start", { side: which });
  try {
    await navigator.mediaDevices.getUserMedia({ audio: true }).then((s) => s.getTracks().forEach((t) => t.stop()));
    const s = await post("/calls", Object.assign({ demo: K }, which === "boss" ? { mode: "boss" } : {}));
    if (cur !== mine) { endCall(s.call, "switched"); return; }
    callId = s.call; ev("link", { side: which });
    const tools = which === "boss" ? bossTools : Object.fromEntries(TOOLS.map((n) => [n, async (args) => { try { return (await post("/calls/" + callId + "/tool", { name: n, args })).result; } catch (x) { return "That did not work: " + x.message; } }]));
    const cv = await Conversation.startSession({
      signedUrl: s.signedUrl, connectionType: "websocket", clientTools: tools,${lib.worklet ? ` libsampleratePath: ${JSON.stringify(lib.worklet)},` : ""}
      onConnect: () => { if (cur !== mine) return; live = true; ev("connected", { side: which }); if (which === "patient") { $("call").hidden = true; $("hang").hidden = false; } say(which === "boss" ? "Live: talk, or tap a screen" : "Connected"); meters(true);
        if (which === "boss" && patientCall.length) setTimeout(() => note("The call they just made as a patient, word for word: " + patientCall.map((l) => (l.who === "voice" ? D.who : "Patient") + ": " + l.text).join(" | ")), 300); },
      onMessage: (m) => { if (cur !== mine) return; const t = (m.message || "").replace(/\\[[a-z ]{2,20}\\]\\s*/g, "").trim(); if (!t.replace(/[.\\s…]/g, "")) return; const who = m.role === "user" ? "caller" : "voice";
        if (who === "voice" && !lines.some((l) => l.who === "voice")) ev("first-word", { side: which, ms: Math.round(performance.now() - T0.at) });
        lines.push({ who, text: t }); caption(who === "voice" ? D.who : "You", t);
        if (which === "patient" && who === "caller" && SWITCH_WORDS.test(t)) toBoss(); },
      onDisconnect: () => { if (cur !== mine) return; cur = null; conv = null; live = false; finish(); if (which === "boss") { $("bstatus").textContent = "Call ended"; $("bhang").hidden = true; $("bcall").hidden = false; } },
      onError: (m) => say("Error: " + m),
    });
    if (cur !== mine) { cv.endSession().catch(() => {}); if (callId === s.call) callId = null; endCall(s.call, "switched"); return; }
    conv = cv;
  } catch (x) { live = false; if (cur === mine && callId) { endCall(callId, ("failed: " + ((x && x.message) || "no connection")).slice(0, 40)); callId = null; } say(/Permission|NotAllowed/i.test(x.name + x.message) ? "Allow the microphone to talk to " + D.who + "." : x.message); if (which === "patient") $("call").disabled = false; else { $("bhang").hidden = true; $("bcall").hidden = false; } }
}
// a call the server opened is always closed, also when the line never came up or the side switched first
function endCall(id, reason) { if (id) navigator.sendBeacon(base + "/calls/" + id + "/end", JSON.stringify({ reason, transcript: [] })); }
function finish() {
  meters(false);
  if (callId) { navigator.sendBeacon(base + "/calls/" + callId + "/end", JSON.stringify({ reason: switching ? "switched" : "hangup", transcript: lines })); if (side === "patient" && lines.length) patientCall = lines.slice(); }
  callId = null;
  if (side === "patient") { $("hang").hidden = true; $("call").hidden = false; $("call").disabled = false; if (!switching) say("Call ended. Call again, or switch to boss mode."); }
}
async function hangUp() { const c = conv, was = cur; conv = null; cur = null; if (was) { live = false; finish(); } if (c) await c.endSession().catch(() => {}); }
async function toBoss() { if (switching) return; switching = true; ev("switch", { to: "boss" }); await hangUp(); switching = false; screen = "inbox"; await start("boss"); }
async function toPatient() { if (switching) return; switching = true; ev("switch", { to: "patient" }); await hangUp(); switching = false; start("patient").catch(() => {}); }
$("call").onclick = () => start("patient");
$("hang").onclick = () => hangUp().then(() => say("Call ended. Call again, or switch to boss mode."));
$("to-boss").onclick = () => toBoss();
$("to-patient").onclick = async () => { switching = true; await hangUp(); switching = false; side = "patient"; document.body.classList.remove("boss"); $("patient").hidden = false; $("bossside").hidden = true; $("call").hidden = false; $("hang").hidden = true; $("call").disabled = false; say("Ready. Tap the green button to call " + D.who + "."); };
$("bhang").onclick = () => hangUp().then(() => { $("bstatus").textContent = "Call ended"; $("bhang").hidden = true; $("bcall").hidden = false; });
$("bcall").onclick = () => start("boss");
render("inbox");
// a typed line on the live call, as if said (the proof script's caller, and anyone without a microphone voice)
window.__demo.say = (t) => { if (!conv || !live) return false; try { conv.sendUserMessage(t); } catch { return false; } lines.push({ who: "caller", text: t }); caption("You", t); if (side === "patient" && SWITCH_WORDS.test(t)) toBoss(); return true; };
import(${JSON.stringify(lib.client)}).then((m) => { Conversation = m.Conversation; $("call").disabled = false; say("Ready. Tap the green button to call " + D.who + "."); }).catch(() => say("The call could not load. Reload the page."));
addEventListener("pagehide", () => { if (conv) { conv.endSession().catch(() => {}); finish(); } else if (callId) { endCall(callId, "left"); callId = null; } });
</script></body></html>`;
}
