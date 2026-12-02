import { describe, expect, it, vi } from "vitest";

// His call c3de5b06 (29 Nov): he asked for English and the voice kept falling back to Spanish; it asked "¿Sigues conmigo?"
// again and again while he was speaking ("you interrupt me to ask me if I'm there while I'm literally talking, bro").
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
import { CallEngine, STILL_WITH_ME_LINE, STILL_WITH_ME_LINE_ES, askedLang, lineLang, type Media, type VoiceApi } from "./engine";
import { setCallLang } from "./callLang";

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
const checkIns = () => said.filter((n) => n.includes(`say exactly "${STILL_WITH_ME_LINE}"`) || n.includes(`say exactly "${STILL_WITH_ME_LINE_ES}"`));
/** his voice on the microphone: loud enough to be speech (about -30 dB), his words not in yet. */
const SPEAKING = 0.6;

describe("no check-in while he talks: his silence is measured on his microphone", () => {
  it("20 s of his speech (words not in yet) gets no check-in; 10 s of silence after it gets exactly one", async () => {
    setCallLang("en");
    const f = setup();
    await f.engine.start();
    hooks.onLive("conv_1");
    await f.speak("Hi Sam, what's on your mind?");
    level = SPEAKING; // he starts at once and talks for 20 s; ElevenLabs sends his words only when his turn ends
    await f.run(20_000);
    expect(checkIns()).toHaveLength(0);
    level = 0.01; // room noise (the line's raw volume: about 0.16 on the 0..1 meter)
    hooks.onLine("owner", "So I think we have just too many objectives and I want to consolidate them into one per project.");
    await f.run(4_000);
    expect(checkIns()).toHaveLength(0);
    await f.run(6_000); // 10 s of silence: he spoke last, so the reply is the voice's (OWED_REPLY_MS), no check-in yet
    expect(checkIns()).toHaveLength(0);
    await f.run(6_000); // 16 s: the voice never answered, so it checks in once
    expect(checkIns()).toHaveLength(1);
  });

  it("the voice spoke last: the check-in comes after 5 s of his silence", async () => {
    setCallLang("en");
    const f = setup();
    await f.engine.start();
    hooks.onLive("conv_1");
    level = SPEAKING;
    await f.run(6_000);
    level = 0.01;
    hooks.onLine("owner", "Do you agree the engine gets its own objective?");
    await f.speak("Yes, give it its own objective. Agree?");
    await f.run(4_000);
    expect(checkIns()).toHaveLength(0);
    await f.run(2_000);
    expect(checkIns()).toHaveLength(1);
  });

  it("the line's own speech score counts as his voice too", async () => {
    setCallLang("en");
    const f = setup();
    await f.engine.start();
    hooks.onLive("conv_1");
    await f.speak("Hi Sam.");
    for (let i = 0; i < 40; i++) {
      hooks.onVad(0.9);
      await f.run(500);
    }
    expect(checkIns()).toHaveLength(0);
    await f.run(16_000); // he spoke last: the check-in waits OWED_REPLY_MS
    expect(checkIns()).toHaveLength(1);
  });

  it("a pause shorter than the check-in inside his long turn is not a silence", async () => {
    setCallLang("en");
    const f = setup();
    await f.engine.start();
    hooks.onLive("conv_1");
    await f.speak("Hi Sam.");
    level = SPEAKING;
    await f.run(8_000);
    level = 0;
    await f.run(3_000); // he draws breath
    level = SPEAKING;
    await f.run(8_000);
    expect(checkIns()).toHaveLength(0);
  });
});

describe("the call keeps the language he asks for", () => {
  it("picked Spanish, he asks for English: every check-in after it is English and the agent is told once", async () => {
    setCallLang("es");
    const f = setup();
    await f.engine.start();
    hooks.onLive("conv_1");
    await f.speak("Hola Sam, soy Marcus. ¿Empezamos?");
    hooks.onLine("owner", "But let's talk, let's talk in English, bro.");
    expect(notes.filter((n) => n.includes("He asked for English"))).toHaveLength(1);
    await f.speak("Sure, we can switch to English.");
    await f.run(6_000);
    expect(said.filter((n) => n.includes(`"${STILL_WITH_ME_LINE}"`))).toHaveLength(1);
    expect(said.filter((n) => n.includes(STILL_WITH_ME_LINE_ES))).toHaveLength(0);
    // a Spanish word of his later does not switch it back; only his asking does
    hooks.onLine("owner", "Sí, ¿me escuchas?");
    await f.speak("Yes, I hear you.");
    await f.run(6_000);
    expect(said.filter((n) => n.includes(STILL_WITH_ME_LINE_ES))).toHaveLength(0);
    expect(notes).toHaveLength(1);
  });

  it("picked Spanish, his first line is plain English: the call goes English", async () => {
    setCallLang("es");
    const f = setup();
    await f.engine.start();
    hooks.onLive("conv_1");
    await f.speak("Hola Sam.");
    hooks.onLine("owner", "So I think we have just too many objectives, I want to consolidate.");
    expect(notes).toHaveLength(1);
    await f.speak("Got it.");
    await f.run(6_000);
    expect(said.filter((n) => n.includes(STILL_WITH_ME_LINE_ES))).toHaveLength(0);
  });

  it("reads what he asks for and the language of a plain line", () => {
    expect(askedLang("can you talk in English, bro?")).toBe("en");
    expect(askedLang("háblame en español")).toBe("es");
    expect(askedLang("let's talk, let's talk in English")).toBe("en");
    expect(askedLang("I like the English market")).toBeUndefined();
    expect(lineLang("Sí, ¿me escuchas?")).toBeUndefined();
    expect(lineLang("y tú conmigo, sigues conmigo o no? Porque yo estoy hablando todo el rato")).toBe("es");
    expect(lineLang("But I was just talking, man. Did you hear me or not?")).toBe("en");
  });
});
