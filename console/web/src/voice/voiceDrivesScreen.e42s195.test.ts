// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

// His call call_1a3080f1 (13 Dec): "Can you put it on my screen?" and "it could actually show up, show me like the items
// on the inbox, and I can kind of voice control it fully ... I saw it happening once, but it seems like we have lost it".
// It had run (the card the call is on marked on his inbox), and was lost on 29 Nov when his desk Call
// moved to /api/voice/coach: only the old /api/voice line held the page's hands. Now the desk call holds them
// again, the card or objective it reads opens on his screen from any page, and show_on_screen opens a page by voice.
let hooks: any;
vi.mock("./elevenSession", () => ({
  ELEVEN_ASK_WAIT_MS: 100_000,
  startEleven: async (h: any) => {
    hooks = h;
    return { end: async () => undefined, mute: () => undefined, id: () => "conv_1", say: () => undefined, restartMic: async () => undefined, context: () => undefined, volume: () => undefined, level: () => 0 };
  },
}));
import { CallEngine, type Media, type VoiceApi } from "./engine";
import { CallTab } from "./CallProvider";
import { inboxHands } from "./SectionCall";
import { openOnScreen, setScreenGo, showWhenDrawn } from "./screen";
import { setCallLang } from "./callLang";

afterEach(() => {
  setScreenGo(undefined);
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function setup(tool: (name: string, args: Record<string, unknown>) => unknown) {
  const timers: { fn: () => void; ms: number; next: number; on: boolean }[] = [];
  const clock = { t: 0, now: () => clock.t, every: (fn: () => void, ms: number) => (timers.push({ fn, ms, next: ms, on: true }), timers.length - 1) as any, stop: (i: any) => void (timers[i] && (timers[i].on = false)) };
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
    tool: vi.fn(async (_id: string, name: string, args: Record<string, unknown>) => tool(name, args)),
    lookup: vi.fn(),
  } as unknown as VoiceApi;
  return { engine: new CallEngine(api, media, clock as any), api };
}

describe("call_1a3080f1: the desk call moves his screen", () => {
  it("his desk Call (the Team desk manager, /api/voice/coach) holds the page's hands, as the old desk line did", () => {
    const tab = new CallTab(undefined);
    for (const base of ["/api/voice/coach", "/api/voice"]) {
      const hands = tab.call(base).engine.hands as any;
      expect(hands?.press).toBeTypeOf("function");
      expect(hands?.show).toBeTypeOf("function");
      expect(hands?.open).toBeTypeOf("function");
    }
    // an objective manager's call walks no inbox: it presses nothing
    expect((tab.call("/api/objectives/x/voice").engine.hands as any)?.press).toBeUndefined();
  });

  it("show me E907-A1: the card opens on his inbox from the chat page, and objective 1 opens its own page", async () => {
    setCallLang("en");
    const went: string[] = [];
    window.history.pushState({}, "", "/chat"); // he is on his chat, where the call runs
    setScreenGo((to) => {
      went.push(to);
      window.history.pushState({}, "", to);
      // the inbox draws its cards a moment after it opens
      if (to === "/inbox") setTimeout(() => (document.body.innerHTML = '<ul><li data-inbox-card="ask:w_10">E907-A1</li></ul>'), 50);
    });
    const f = setup((name, args) => {
      if (name === "read_card" && args.code === "E907-A1") return { place: "card 4 of 12", id: "w_10", title: "Your weekly yes on the objectives list", pos: 4, total: 12 };
      if (name === "read_objective") return { place: "objective 1 of 15", id: "kernel-priorities", title: "Kernel: Keep clear priorities", objective: "Kernel…", pos: 1, total: 15 };
      return {};
    });
    f.engine.hands = inboxHands();
    await f.engine.start();
    hooks.onLive("conv_1");

    const card = JSON.parse(await hooks.tools.show_on_screen({ page: "card", code: "E907-A1" }));
    expect(card.id).toBe("w_10");
    expect((f.api.tool as any).mock.calls.at(-1).slice(1)).toEqual(["read_card", { code: "E907-A1" }]);
    expect(went).toEqual(["/inbox"]);
    await vi.waitFor(() => expect(document.querySelector('[data-inbox-card="ask:w_10"]')!.hasAttribute("data-on-call")).toBe(true));
    expect(f.engine.view().onCard?.id).toBe("w_10");

    // the objective the voice reads opens on his screen by itself
    await hooks.tools.read_objective({ number: 1 });
    expect(went.at(-1)).toBe("/sets/kernel-priorities");

    // and the pages by name
    expect(await hooks.tools.show_on_screen({ page: "objectives" })).toMatch(/^shown: his objectives/);
    expect(went.at(-1)).toBe("/");
    expect(await hooks.tools.show_on_screen({ page: "chat" })).toMatch(/^shown: his chat/);
    expect(went.at(-1)).toBe("/chat");
    // already there: nothing moves
    const n = went.length;
    await hooks.tools.show_on_screen({ page: "chat" });
    expect(went.length).toBe(n);
  });

  it("says plainly when the screen cannot move or the page is unknown, never claims it showed", () => {
    expect(openOnScreen({ page: "inbox" })).toBe("not shown: this screen cannot move");
    setScreenGo(() => undefined);
    expect(openOnScreen({ page: "settings" })).toMatch(/^not shown: no page called settings/);
    expect(openOnScreen({ page: "objective" })).toBe("not shown: say which objective");
  });

  it("a card not drawn in time is not marked", async () => {
    expect(await showWhenDrawn(() => false, 60, 20)).toBe(false);
  });
});
