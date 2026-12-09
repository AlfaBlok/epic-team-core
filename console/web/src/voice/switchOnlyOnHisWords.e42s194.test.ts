import { describe, expect, it, vi } from "vitest";

// His call call_d3408c26 (9 Dec): the desk voice switched him to the House manager when he only asked about
// next destinations, and the line went back to the desk when the House manager only offered it ("Why did the guy just
// pass me back to you? I didn't ask for it."). Only his own words switch who he talks to; a topic never does.
const notes: string[] = [];
let hooks: any;
vi.mock("./elevenSession", () => ({
  ELEVEN_ASK_WAIT_MS: 100_000,
  startEleven: async (h: any) => {
    hooks = h;
    return { end: async () => undefined, mute: () => undefined, id: () => "conv_1", say: () => undefined, restartMic: async () => undefined, context: (t: string) => notes.push(t), volume: () => undefined, level: () => 0 };
  },
}));
import { CallEngine, type Media, type VoiceApi } from "./engine";
import { setCallLang } from "./callLang";
import { asksForSwitch, heAskedToSwitch } from "./switchAsk";

const SWITCHES: Record<string, { name: string; person?: string; result: string }> = {
  "House: Buy a house": { name: "House: Buy a house manager", result: "SWITCHED: House" },
  desk: { name: "Team desk manager", person: "Marcus", result: "SWITCHED: Marcus" },
};
function setup() {
  notes.length = 0;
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
  const say = async (who: "owner" | "voice", text: string) => {
    if (who === "voice") hooks.onMode(true);
    hooks.onLine(who, text);
    await run(500);
    if (who === "voice") hooks.onMode(false);
  };
  const switches = () => (api.lookup as any).mock.calls.filter((c: any[]) => c[1] === "switch_to").map((c: any[]) => c[2].to);
  return { engine, run, say, switches };
}

describe("call_d3408c26 replayed: a topic never switches, his words do", () => {
  it("he asks about next destinations: the desk voice tries to switch to House and the page refuses", async () => {
    setCallLang("en");
    const f = setup();
    await f.engine.start();
    hooks.onLive("conv_1");
    await f.say("owner", "I wonder if you could just, uh, keep me up on what they said about possible next, uh, destinations.");
    await f.say("voice", "That's the house decision, so let me switch you to its manager to keep us focused.");
    const r = await hooks.tools.switch_to({ to: "House: Buy a house" });
    expect(r).toMatch(/^NOT SWITCHED: he did not ask/);
    expect(f.switches()).toEqual([]);
    expect(f.engine.view().speaker).toBeUndefined();
    expect(f.engine.view().lines.at(-1)).toMatchObject({ who: "tool", text: "kept the line: he did not ask to switch" });
  });

  it('the House manager offers "or I\'ll hand you back to the desk": the line stays with House', async () => {
    setCallLang("en");
    const f = setup();
    await f.engine.start();
    hooks.onLive("conv_1");
    await f.say("owner", "Put me through to the house manager.");
    await hooks.tools.switch_to({ to: "House: Buy a house" });
    expect(f.engine.view().speaker).toBe("House: Buy a house manager");
    await f.run(20_000);
    await f.say("owner", "Oh my God, man. You're really fucking- you're fucking me, man. You enjoy it? You like it?");
    await f.say("voice", "No, I don't. Say the word and I'll go back through the criteria and bring you the real candidates, or I'll hand you back to the desk.");
    await f.say("owner", "Is that what you want to do?");
    await f.run(6_000);
    // the page no longer takes the line back on the voice's own words
    expect(f.switches()).toEqual(["House: Buy a house"]);
    expect(f.engine.view().speaker).toBe("House: Buy a house manager");
    expect(notes.at(-1)).toContain("he never asked for it");
    // and the voice calling switch_to itself is refused too
    expect(await hooks.tools.switch_to({ to: "desk" })).toMatch(/^NOT SWITCHED/);
    expect(f.engine.view().speaker).toBe("House: Buy a house manager");
  });

  it('he says "back to the desk": the line goes back, his own ask', async () => {
    setCallLang("en");
    const f = setup();
    await f.engine.start();
    hooks.onLive("conv_1");
    await f.say("owner", "Can you pass me to the House manager?");
    await hooks.tools.switch_to({ to: "House: Buy a house" });
    await f.say("owner", "Okay, take me back to the desk.");
    await f.say("voice", "Handing you back to the desk now.");
    await hooks.tools.switch_to({ to: "desk" });
    expect(f.switches()).toEqual(["House: Buy a house", "desk"]);
    expect(f.engine.view().speaker).toBe("Team desk manager");
  });

  it("he says back to the desk and the voice only says it: the page switches for him", async () => {
    setCallLang("en");
    const f = setup();
    await f.engine.start();
    hooks.onLive("conv_1");
    await f.say("owner", "Put me through to House.");
    await hooks.tools.switch_to({ to: "House: Buy a house" });
    await f.run(20_000);
    await f.say("owner", "Back to the desk, please.");
    await f.say("voice", "Handing you back to the desk now.");
    await f.run(5_000);
    expect(f.engine.view().speaker).toBe("Team desk manager");
  });

  it("the voice asks once and he says yes: that is his ask", async () => {
    setCallLang("en");
    const f = setup();
    await f.engine.start();
    hooks.onLive("conv_1");
    await f.say("owner", "What did they say about next destinations?");
    await f.say("voice", "That's the house decision. Want me to put you through to its manager?");
    await f.say("owner", "Yeah, go ahead.");
    expect(await hooks.tools.switch_to({ to: "House: Buy a house" })).toBe("SWITCHED: House");
    expect(f.engine.view().speaker).toBe("House: Buy a house manager");
  });
});

describe("what counts as his ask", () => {
  it("his asks switch", () => {
    for (const s of [
      "Put me through to House.",
      "put me through to the house manager",
      "Pass me to Sam.",
      "Can you pass me to the manager of my second objective, please?",
      "Back to the desk.",
      "Take me back to the desk.",
      "Let me talk to the house manager.",
      "I want to speak with Marcus.",
      "Switch me to Notes.",
      "Talk to Lucía.",
      "Me puedes pasar con el Team Desk",
      "Pásame con el de la casa",
      "Quiero hablar con el manager de la casa",
      "Vuelve al desk",
    ])
      expect(asksForSwitch(s), s).toBe(true);
  });

  it("a topic, his anger or a language never switch", () => {
    for (const s of [
      "I wonder if you could just, uh, keep me up on what they said about possible next, uh, destinations.",
      "What's the summer like in Grenoble?",
      "Is that what you want to do?",
      "Why did the guy just pass me back to you? I didn't ask for it.",
      "Do you realize that I'm trying to buy a house?",
      "And let's switch back to English.",
      "Can you speak Spanish now?",
      "Let's go back to the criteria.",
      "Not now, but it's fucking hot.",
      "No, stay with me.",
    ])
      expect(asksForSwitch(s), s).toBe(false);
  });

  it('an either-way offer ("house manager back on, or stay with me?") takes his pick, never a bare yes', () => {
    const offer = { who: "voice", text: "So: house manager back on, or do you want to stay with me?" };
    expect(heAskedToSwitch([offer, { who: "owner", text: "Yes." }])).toBe(false);
    expect(heAskedToSwitch([offer, { who: "owner", text: "The house manager." }])).toBe(true);
    expect(heAskedToSwitch([offer, { who: "owner", text: "Stay with you." }])).toBe(false);
  });

  it("only his latest turn counts: an old ask does not carry a later switch", () => {
    expect(
      heAskedToSwitch([
        { who: "owner", text: "Put me through to House." },
        { who: "voice", text: "House manager here." },
        { who: "owner", text: "What's the summer like in Grenoble?" },
        { who: "voice", text: "Let me hand you back to the desk." },
      ]),
    ).toBe(false);
  });
});
