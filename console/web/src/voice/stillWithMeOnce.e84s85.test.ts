import { describe, expect, it, vi } from "vitest";

// A user's call: "I wish you didn't ask me so much ... interrupting the flow"; and from a review:
// "In a long silence it checked in twice." On the ElevenLabs line (production's calls) the page says the check-in once
// per silence; anything the agent starts on its own in that same silence is kept silent and off the screen.
const said: string[] = [];
const volume: number[] = [];
let hooks: any;
vi.mock("./elevenSession", () => ({
  ELEVEN_ASK_WAIT_MS: 100_000,
  startEleven: async (h: any) => {
    hooks = h;
    return { end: async () => undefined, mute: () => undefined, id: () => "conv_1", say: (n: string) => said.push(n), restartMic: async () => undefined, context: () => undefined, volume: (v: number) => volume.push(v) };
  },
}));
import { CallEngine, STILL_WITH_ME_LINE, type Media, type VoiceApi } from "./engine";

function setup() {
  said.length = 0;
  volume.length = 0;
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
const checkIns = () => said.filter((n) => n.includes(`say exactly "${STILL_WITH_ME_LINE}"`));

describe("the silence check-in: once per silence", () => {
  it("a 45-second silence gets exactly one check-in; the agent's own repeat is kept silent and off the screen", async () => {
    const f = setup();
    await f.engine.start();
    hooks.onLive("conv_1");
    await f.speak("Hi there, what's on your mind?");
    await f.run(4_000);
    expect(checkIns()).toHaveLength(0);
    await f.run(2_000);
    expect(checkIns()).toHaveLength(1);
    await f.speak(STILL_WITH_ME_LINE);
    await f.run(30_000);
    // ElevenLabs' turn timeout wakes the agent again: it starts a second check-in (its TEST call did, at 47 s)
    hooks.onMode(true);
    expect(f.engine.view().speaking).toBe(""); // no speaking mark for a muted repeat
    hooks.onLine("voice", STILL_WITH_ME_LINE);
    await f.run(1_500);
    hooks.onMode(false);
    await f.run(10_000);
    expect(checkIns()).toHaveLength(1);
    expect(f.voiceLines().filter((t) => t === STILL_WITH_ME_LINE)).toHaveLength(1);
    expect(volume).toEqual([0, 1]); // muted for the repeat, back after it
  });

  it("he speaks: the next silence gets its own one check-in", async () => {
    const f = setup();
    await f.engine.start();
    hooks.onLive("conv_1");
    await f.speak("Hi there.");
    await f.run(6_000);
    await f.speak(STILL_WITH_ME_LINE);
    hooks.onLine("owner", "yes, sorry, go on");
    await f.speak("Sure. Go on.");
    await f.run(4_000);
    expect(checkIns()).toHaveLength(1);
    await f.run(2_000);
    expect(checkIns()).toHaveLength(2);
    expect(volume).toEqual([]);
  });

  it("no check-in while a lookup is still working, and its answer is heard even after a check-in", async () => {
    const f = setup();
    let answer!: (s: { text: string }) => void;
    f.api.status.mockImplementation(() => new Promise((ok) => (answer = ok)));
    await f.engine.start();
    hooks.onLive("conv_1");
    await f.speak("Hi there.");
    await f.run(6_000);
    await f.speak(STILL_WITH_ME_LINE);
    hooks.onLine("owner", "how are we doing?");
    const p = hooks.tools.quick_status({});
    await f.run(20_000);
    expect(checkIns()).toHaveLength(1); // the lookup holds it
    answer({ text: "Three green." });
    await p;
    await f.speak("Three of your objectives are green.");
    expect(volume).toEqual([]);
    expect(f.voiceLines()).toContain("Three of your objectives are green.");
  });

  it("before the greeting has been said there is no check-in", async () => {
    const f = setup();
    await f.engine.start();
    hooks.onLive("conv_1");
    await f.run(8_000);
    expect(checkIns()).toHaveLength(0);
  });
});
