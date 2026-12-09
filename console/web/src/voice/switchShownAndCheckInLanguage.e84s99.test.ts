import { describe, expect, it, vi } from "vitest";

// His call call_f096e9a9 (29 Nov): "when the switch went back to Sam, Alex stood on my UX ... only caught the
// first switch", and the voice asked "¿Sigues conmigo?" on an English call after "let's switch back to English".
const said: string[] = [];
const volume: number[] = [];
const notes: string[] = [];
let level = 0;
let hooks: any;
vi.mock("./elevenSession", () => ({
  ELEVEN_ASK_WAIT_MS: 100_000,
  startEleven: async (h: any) => {
    hooks = h;
    return { end: async () => undefined, mute: () => undefined, id: () => "conv_1", say: (n: string) => said.push(n), restartMic: async () => undefined, context: (t: string) => notes.push(t), volume: (v: number) => volume.push(v), level: () => level };
  },
}));
import { CallEngine, STILL_WITH_ME_LINE, STILL_WITH_ME_LINE_ES, askedLang, type Media, type VoiceApi } from "./engine";
import { setCallLang } from "./callLang";

// what the console's switch_to answers (server voice/switchTo.ts + app.ts switchOn): who is on the line now
const SWITCHES: Record<string, { name: string; person?: string; face?: string; result: string }> = {
  "Voice: Get to MVP": { name: "Voice: Get to MVP manager", result: "SWITCHED: you are now the Voice: Get to MVP manager" },
  "Notes: Get to MVP": { name: "Notes: Get to MVP manager", person: "Alex", face: "/api/managers/alex/face", result: "SWITCHED: Alex" },
  desk: { name: "Team desk manager", person: "Sam", face: "/api/managers/sam/face", result: "SWITCHED: Sam" },
};
function setup() {
  said.length = 0;
  volume.length = 0;
  notes.length = 0;
  level = 0;
  const timers: { fn: () => void; ms: number; next: number; on: boolean }[] = [];
  const clock = {
    t: 0,
    now: () => clock.t,
    every: (fn: () => void, ms: number) => (timers.push({ fn, ms, next: clock.t + ms, on: true }), timers.length - 1) as any,
    stop: (i: any) => void (timers[i] && (timers[i].on = false)),
  };
  const run = async (ms: number) => {
    const end = clock.t + ms;
    for (;;) {
      const due = timers.filter((x) => x.on && x.next <= end).sort((a, b) => a.next - b.next)[0];
      if (!due) break;
      clock.t = due.next;
      due.next += due.ms;
      due.fn();
      await new Promise((r) => setTimeout(r, 0));
    }
    clock.t = end;
  };
  const track: any = { enabled: true, stop: vi.fn() };
  const media: Media = { microphone: vi.fn(async () => ({ getAudioTracks: () => [track], getTracks: () => [track] }) as any), peer: () => ({}) as any, exchange: vi.fn(), play: vi.fn() };
  const call = { id: "call_1", costUsd: 0, seconds: 0, usdPerMin: null };
  const api = {
    start: vi.fn(async () => ({ call: { ...call, startedAt: "" }, clientSecret: "", expiresAt: 0, model: "eleven", provider: "elevenlabs" as const, signedUrl: "wss://x", limits: { callMaxMin: 45, callWarnMin: 43, quietHangupS: 60, checkInS: 5, monthCapUsd: 25 } })),
    beat: vi.fn(async () => ({ call, monthUsd: 0 })),
    usage: vi.fn(),
    end: vi.fn(async () => ({ call, monthUsd: 0 })),
    status: vi.fn(),
    ask: vi.fn(),
    askState: vi.fn(),
    tool: vi.fn(),
    lookup: vi.fn(async (_id: string, _n: string, a: Record<string, unknown>) => ({ name: "switch_to", result: JSON.stringify(SWITCHES[String(a.to)] ?? { name: "", result: "NOT SWITCHED" }) })),
  } as unknown as VoiceApi;
  const engine = new CallEngine(api, media, clock as any);
  const speak = async (text: string, ms = 1_500) => {
    hooks.onMode(true);
    hooks.onLine("voice", text);
    await run(ms);
    hooks.onMode(false);
  };
  const voiceLines = () => engine.view().lines.filter((l) => l.who === "voice").map((l) => l.text);
  return { engine, run, speak, voiceLines, api: api as any };
}
// only his words switch (call_d3408c26): each switch here follows his ask
const asks = (to: string) => hooks.onLine("owner", to === "desk" ? "Back to the desk, please." : `Pass me to the ${to} manager.`);
const switchOn = async (to: string) => (asks(to), hooks.tools.switch_to({ to }));
const checkIns = (l: string) => said.filter((n) => n.includes(`say exactly "${l}"`));
const shown = (e: CallEngine) => ({ speaker: e.view().speaker, person: e.view().speakerPerson, face: e.view().speakerFace });

describe("the name on his screen follows every switch, the switch back too", () => {
  it("Voice, then Notes (Alex), then back to the desk (Sam), then Voice again: each one shows", async () => {
    setCallLang("en");
    const f = setup();
    await f.engine.start();
    hooks.onLive("conv_1");
    expect(shown(f.engine).speaker).toBeUndefined();
    await switchOn("Voice: Get to MVP");
    expect(shown(f.engine)).toEqual({ speaker: "Voice: Get to MVP manager", person: undefined, face: undefined });
    await switchOn("Notes: Get to MVP");
    expect(shown(f.engine)).toEqual({ speaker: "Notes: Get to MVP manager", person: "Alex", face: "/api/managers/alex/face" });
    await switchOn("desk");
    expect(shown(f.engine)).toEqual({ speaker: "Team desk manager", person: "Sam", face: "/api/managers/sam/face" });
    await switchOn("Voice: Get to MVP");
    // Alex's name and face never stay up after another switch
    expect(shown(f.engine)).toEqual({ speaker: "Voice: Get to MVP manager", person: undefined, face: undefined });
    const switched = f.engine.view().lines.filter((l) => l.who === "tool" && l.text.startsWith("switched to")).map((l) => l.text);
    expect(switched).toEqual(["switched to the Voice: Get to MVP manager", "switched to Alex, the Notes: Get to MVP manager", "switched to Sam, the Team desk manager", "switched to the Voice: Get to MVP manager"]);
  });

  it('the voice says "I\'m the desk again" but never calls switch_to: the page switches back, so Sam shows', async () => {
    setCallLang("en");
    const f = setup();
    await f.engine.start();
    hooks.onLive("conv_1");
    await switchOn("Notes: Get to MVP");
    expect(shown(f.engine).person).toBe("Alex");
    await f.run(20_000);
    asks("desk");
    await f.speak("Understood, Kim. I'm the desk again, and I'm putting a worker on it now.");
    await f.run(5_000);
    expect(shown(f.engine)).toEqual({ speaker: "Team desk manager", person: "Sam", face: "/api/managers/sam/face" });
    expect(notes.at(-1)).toContain("the page did it for you");
    // at the desk already: saying it again switches nothing
    const calls = (f.api.lookup as any).mock.calls.length;
    await f.speak("Going back to the desk now.");
    await f.run(5_000);
    expect((f.api.lookup as any).mock.calls.length).toBe(calls);
  });

  it('"Handing you back to the desk" followed by its own switch_to: the page adds no switch of its own', async () => {
    setCallLang("en");
    const f = setup();
    await f.engine.start();
    hooks.onLive("conv_1");
    await switchOn("Notes: Get to MVP");
    hooks.onLine("owner", "Take me to the Voice manager.");
    await f.speak("Handing you back to the desk now, and he'll take you to the clinic's manager.", 500);
    await hooks.tools.switch_to({ to: "Voice: Get to MVP" });
    await f.run(6_000);
    expect(shown(f.engine).speaker).toBe("Voice: Get to MVP manager");
    expect((f.api.lookup as any).mock.calls.map((c: any[]) => c[2].to)).toEqual(["Notes: Get to MVP", "Voice: Get to MVP"]);
  });

  it("a switch that finds no objective leaves the name of who is really on the line", async () => {
    setCallLang("en");
    const f = setup();
    await f.engine.start();
    hooks.onLive("conv_1");
    await switchOn("Notes: Get to MVP");
    await switchOn("Get to MVP");
    expect(shown(f.engine).person).toBe("Alex");
  });
});

describe("the check-in follows the call's language", () => {
  it('English call, "speak Spanish now?", then "let\'s switch back to English": the check-in is English', async () => {
    setCallLang("en");
    const f = setup();
    await f.engine.start();
    hooks.onLive("conv_1");
    await f.speak("Hi Kim, Sam here, your Team desk manager. What's on your mind?");
    hooks.onLine("owner", "Um, how are you, man? Can you speak Spanish now?");
    await f.speak("Bien, Kim, gracias. Sí, claro, hablamos en español desde ahora.");
    hooks.onLine("owner", "And let's switch back to English.");
    await f.speak("Sure, back to English. What's on your mind?");
    await f.run(6_000);
    expect(checkIns(STILL_WITH_ME_LINE)).toHaveLength(1);
    expect(checkIns(STILL_WITH_ME_LINE_ES)).toHaveLength(0);
    expect(notes.at(-1)).toContain("He asked for English");
  });

  it("the call went Spanish, then he speaks plain English two lines in a row: the check-in goes English", async () => {
    setCallLang("es");
    const f = setup();
    await f.engine.start();
    hooks.onLive("conv_1");
    await f.speak("Hola Kim, soy Sam.");
    hooks.onLine("owner", "Vale, quiero que hablemos de lo que está pendiente para mí, por favor.");
    await f.speak("Claro.");
    hooks.onLine("owner", "So right now, what is the biggest gap that I have to look at?");
    await f.speak("Okay.");
    hooks.onLine("owner", "I think we should look at the house first and then the clinic.");
    await f.speak("Got it, the house first.");
    await f.run(6_000);
    expect(checkIns(STILL_WITH_ME_LINE)).toHaveLength(1);
    expect(checkIns(STILL_WITH_ME_LINE_ES)).toHaveLength(0);
  });

  it("reads every way he asks to switch back", () => {
    for (const t of ["And let's switch back to English.", "go back to English", "back to English please", "English now", "can we change back to English?"]) expect(askedLang(t), t).toBe("en");
    for (const t of ["Can you speak Spanish now?", "switch back to Spanish", "en español"]) expect(askedLang(t), t).toBe("es");
    expect(askedLang("I like the English market")).toBeUndefined();
  });
});
