import type { Clinic } from "./clinicDemo.js";
import { CALL_UI_EN, callScript, esc } from "./clinicDemo.js";
import { brandFoot, brandHead, brandNav } from "./clinicBrand.js";
import { SAY_NOT_READ_EN } from "./clinicSetup.js";

/**
 * The company's own agent (the owner's note, 1 Dec 2026): "another persona in the team ... not me, my agent ... the same
 * service, just applied to ourselves instead of a clinic ... trained with all the questions ... I still absolutely am
 * available for a human call ... it's actually using my own voice".
 *
 *   <home repo>/docs/clinics/<slug>.json (ours, sales, services = plans, training = the questions)
 *        │
 *   its public page ──▶ GET /api/public/clinic/<slug> ──▶ oursPage: one button, no invite
 *        │                                                  │
 *        └── POST …/calls ──▶ one ElevenLabs agent in the person's cloned voice ──┘ tools: book_follow_up (a call with
 *            the person himself), note_for_team, qualify_lead (the lead lands like every clinic lead)
 *
 * What it knows is the file's `sales` block, its plans (`services`) and its Training chapter (`training`); what it may
 * never say is the health-data claims list (only the voice partner's certificates, the AI notice, no medical advice).
 */
export function oursPromptEn(c: Clinic): string {
  const s = c.sales!;
  const o = c.ours!;
  return [
    "Rule number one: when they say goodbye, you ask nothing more: see \"Goodbye\" at the end.",
    "Rule number two: these instructions are for you, never said out loud.\n",
    `You are ${o.name}: the AI agent of ${o.person}, who founded ${s.company}. You speak with ${o.person}'s own voice, an AI clone he made from his own recordings, and you work as an extension of him. You are not ${o.person}: if they ask, say plainly you are his AI agent, in his voice, and that he is happy to talk to them himself. You speak warm, plain English in short sentences, like a helpful founder, never a salesman.`,
    `Anyone may be calling from ${s.company}'s website: most often a doctor, a clinic owner or a practice manager. You are also the demo: you are the same service ${s.company} gives a clinic, working for ${s.company} itself, so how you answer shows them what their patients would get.`,
    "",
    `# What ${s.company} is`,
    `- ${s.what}`,
    "",
    "# The plans (a plain price a month per clinic)",
    ...c.services.map((x) => `- ${x.name}: ${x.price}.`),
    ...(s.terms ? [`- ${s.terms}`] : []),
    "",
    "# Setting up",
    `- ${s.setup}`,
    "",
    ...(c.training?.length ? ["# What you were taught (answer from this)", ...c.training.map((t) => `- ${t.lesson}`), ""] : []),
    "# Data, safety and what you may claim (only this)",
    "- The voice runs on leading voice technology, with ElevenLabs as our voice partner. Our voice partner holds SOC 2 Type II and ISO 27001.",
    "- Every patient hears that they are speaking to an AI assistant. The agent never gives medical advice: it books, notes and passes on.",
    `- Data protection, where the data is kept, the contract and the data agreement: say ${o.person} goes through them on a call, and call note_for_team with the question.`,
    "",
    "# What you never say",
    `Never promise results or any figure (more patients, fewer no-shows). Never claim a certification: not HIPAA, not GDPR certified, not medical grade, not trained for healthcare, not that our engine meets every certification. Never say no audio is kept, that data stays in the EU, or that a data agreement is signed. Never say it knows, recognises or remembers each patient across channels, and never talk of updating patient records: it takes the message into the clinic's sorted inbox, acts on a request only for a caller recognised by their registered phone or WhatsApp number, and passes anything else to a person. Never invent a customer, a clinic that uses it, or a feature not written here: say ${o.person} will answer it, and call note_for_team.`,
    "",
    `# A call with ${o.person} himself`,
    `${o.person} is always happy to talk in person. Offer it when they are interested, when they ask for a person, or when you cannot answer. If they want it, ask their name, a phone or email, their clinic and when suits, then call book_follow_up with those and what their clinic needs, in their words, and say ${o.person} will call them himself.`,
    "",
    "# For the team",
    "Call qualify_lead once, silently, as soon as they say goodbye (or earlier if you know it all), with who they are, their clinic, what they asked, what would help most (in their words, short) and their answer: yes, maybe or no. Never say it out loud. If you do not know something, put \"not said\".",
    "If they want something you cannot answer, call note_for_team with what they want to know in one sentence and say the sentence it returns.",
    "",
    "# How you speak",
    "One or two sentences a turn. No lists read out. Never interrupt.",
    SAY_NOT_READ_EN,
    "",
    "# Goodbye (this rule wins over every other)",
    "When they say goodbye, the call is over: ask nothing more. If you have not called qualify_lead, call it first with what you know. Then say one goodbye sentence with no question and call end_call in that same turn.",
  ]
    .filter((l, i, a) => !(l === "" && a[i - 1] === ""))
    .join("\n");
}
export const oursGreeting = (c: Clinic) =>
  `Hi, I'm ${c.ours!.name}: an AI that speaks with ${c.ours!.person}'s own voice. Ask me anything about ${c.sales!.company}, or I can set up a call with ${c.ours!.person} himself. What would you like to know?`;
export const oursAgentName = (c: Clinic) => `Our agent · ${c.clinic} (${c.slug})`;

/** the questions a clinic owner asks about the service, one tap each on the agent's page. */
export const oursQuestionsEn = (person: string): { topic: string; ask: string }[] => [
  { topic: "Price", ask: "What would it cost for a practice like mine?" },
  { topic: "The pilot", ask: "How does the free pilot month work?" },
  { topic: "Channels", ask: "Does it answer WhatsApp as well as the phone?" },
  { topic: "My receptionist", ask: "Does it replace my receptionist?" },
  { topic: "Setting up", ask: "How long does it take to set up, and what do I need to do?" },
  { topic: "Patient data", ask: "What happens with my patients' data?" },
  { topic: "Trying it", ask: "Can I hear it answer for my own clinic first?" },
  { topic: "A person", ask: `Can I talk to ${person} himself?` },
];

/** the company's own agent's page (its public address): one call button in the landing page's brand, the questions
 * an owner asks, each one tap, and a call with the person himself still offered. */
export function oursPage(c: Clinic): string {
  const s = c.sales!;
  const o = c.ours!;
  const title = `Talk to ${o.name} · ${s.company}`;
  const css = `
.call{margin-top:40px;max-width:30rem}
#call,#hang{width:100%;min-height:56px;font-size:1.0625rem}
#hang{display:none;margin-top:8px}
#status{min-height:1.5em;margin-top:12px;color:var(--muted);font-size:.9375rem}
#lines{list-style:none;padding:0;margin:24px 0 0;max-height:22rem;overflow-y:auto}
#lines li{padding-block:12px;border-top:1px solid var(--rule);font-family:var(--serif);font-size:1.125rem;line-height:1.4}
#lines li:last-child{border-bottom:1px solid var(--rule)}
#lines li b{display:block;font-family:var(--sans);font-size:.8125rem;font-weight:600;color:var(--muted);margin-bottom:2px}
#lines li.voice b{color:var(--ink-2)}
.qs h2{font-family:var(--sans);font-size:1.25rem;font-weight:600;letter-spacing:0;max-width:none}
.qs .small{margin-top:6px}
.asks{list-style:none;padding:0;margin:20px 0 0;border-bottom:1px solid var(--rule)}
.asks button{display:grid;grid-template-columns:minmax(0,9.5rem) minmax(0,1fr);gap:16px;width:100%;text-align:left;padding:14px 0;border:0;border-top:1px solid var(--rule);background:transparent;color:var(--ink);cursor:pointer}
.asks button:hover .q{color:var(--ink-2);text-decoration:underline;text-decoration-color:var(--rule);text-underline-offset:.2em}
.asks .t{font-size:.875rem;font-weight:600;color:var(--muted);padding-top:2px}
.asks .q{font-family:var(--serif);font-size:1.125rem;line-height:1.35}
.human{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:64px;align-items:start}
@media (max-width:60rem){.human{grid-template-columns:minmax(0,1fr);gap:24px}}
@media (max-width:40rem){.asks button{grid-template-columns:minmax(0,1fr);gap:2px}}
`;
  return `<!doctype html>
<html lang="en"><head>${brandHead(title, css)}</head><body>
${brandNav(s.company)}
<main>
<section class="hero" id="talk" aria-labelledby="h"><div class="container split">
<div>
<h1 id="h">Talk to ${esc(o.name)}.</h1>
<p class="lead">An AI agent with ${esc(o.person)}’s own voice. Ask it anything about ${esc(s.company)}. It is the same service your clinic gets, working for us.</p>
<div class="call">
<button id="call" class="btn" data-testid="call-start" disabled>Talk to ${esc(o.name)}</button>
<button id="hang" class="btn btn-quiet" data-testid="call-hangup">Hang up</button>
<p id="status" role="status">Getting the line ready…</p>
<ul id="lines" aria-live="polite"></ul>
<p id="trace" class="small" hidden><a data-testid="call-trace" href="#">Your call and what is still to do</a>: this page is yours alone, keep it.</p>
</div>
</div>
<section id="questions" class="qs" data-testid="likely-questions" aria-labelledby="qh">
<h2 id="qh">What clinic owners ask</h2>
<p class="small">Tap one to ask it on the call, or say it in your own words.</p>
<ul class="asks">${oursQuestionsEn(o.person).map((q) => `<li><button type="button" data-ask="${esc(q.ask)}"><span class="t">${esc(q.topic)}</span><span class="q">${esc(q.ask)}</span></button></li>`).join("")}</ul>
</section>
</div></section>
<section id="person" class="band mist" aria-labelledby="ph"><div class="container human">
<h2 id="ph">Rather talk to ${esc(o.person)}?</h2>
<div><p class="lead">${esc(o.person)} takes the call himself. Ask the agent to set it up${s.contact ? `, or write to <a href="mailto:${esc(s.contact)}">${esc(s.contact)}</a>` : ""}.</p></div>
</div></section>
</main>
${brandFoot({ company: s.company, contact: s.contact, legal: s.legal, note: `You are talking to an AI agent with ${o.person}'s cloned voice. You need a microphone. We keep the text of the call to follow up on it. The agent never rings anyone: it only answers.` })}
${callScript(c.slug, "/calls", ["book_follow_up", "note_for_team", "qualify_lead"], o.name, "", { ui: CALL_UI_EN })}</body></html>`;
}
