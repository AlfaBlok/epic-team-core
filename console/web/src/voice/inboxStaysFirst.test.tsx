// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { DeskCall } from "./DeskCall";
import { CallProvider, CallTab, CallWidget } from "./CallProvider";

// The owner's call call_1a3080f1 (13 Dec): "Somehow this conversation is happening inside the chat, and if I want to go
// into the inbox, I can't do it live". On a call, his inbox and Home show no call bar and no call words above his cards:
// the small floating bar holds the call (Mute, Hang up, back to the call).

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const state = (s: object) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (/\/voice\/coach\/state$/.test(String(url))) return new Response(JSON.stringify(s), { status: 200, headers: { "content-type": "application/json" } });
      return new Response("{}", { status: 404 });
    }),
  );

describe("the inbox stays first during a call", () => {
  for (const home of [false, true]) {
    it(`${home ? "Home" : "the inbox"}: no docked bar or call lines while on a call, the floating bar holds it`, async () => {
      state({ available: true, enabled: true, monthUsd: 0, limits: { monthCapUsd: 25, callMaxMin: 20 } });
      const tab = new CallTab();
      render(
        <CallProvider tab={tab}>
          <MemoryRouter>
            <DeskCall home={home} />
            <CallWidget />
          </MemoryRouter>
        </CallProvider>,
      );
      await screen.findByTestId(home ? "home-desk-call" : "inbox-desk-call");
      expect(screen.queryByTestId("call-widget")).toBeNull();
      // the call goes on (the engine says "starting"): his page keeps nothing of it, the widget floats it
      const h = tab.all()[0];
      expect(h).toBeDefined();
      expect(h.docks).toBe(0);
      const view = h.engine.view();
      act(() => (h.engine as unknown as { set: (v: object) => void }).set({ ...view, phase: "live", lines: [{ who: "owner", text: "take me to my inbox" }] }));
      expect(screen.queryByTestId(home ? "home-desk-call" : "inbox-desk-call")).toBeNull();
      expect(screen.queryByTestId("call-captions")).toBeNull();
      expect(await screen.findByTestId("call-widget")).toBeTruthy();
    });
  }
});
