// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { DeskCall } from "./DeskCall";

// Call first (his WhatsApp note e-c1791e, 28 Nov: "Why are we not call first? ... Having my phone in my pocket and
// being able to talk"): Home opens on one tap to the Team desk manager, the same call as the inbox's, kept on this page.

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

describe("Home calls first", () => {
  it("shows one Call to the Team desk manager, at every width, big on a phone", async () => {
    state({ available: true, enabled: true, monthUsd: 0, limits: { monthCapUsd: 25, callMaxMin: 20 } });
    render(
      <MemoryRouter>
        <DeskCall home />
      </MemoryRouter>,
    );
    const box = await screen.findByTestId("home-desk-call");
    const calls = box.querySelectorAll("[data-call-to]");
    expect(calls).toHaveLength(1);
    const call = calls[0] as HTMLElement;
    expect(call.getAttribute("data-call-to")).toBe("desk");
    expect(call.textContent).toContain("Call Team desk manager");
    // wide: never hidden at a laptop width; the phone makes it a 56 px full-width tap
    expect(call.className).not.toMatch(/(^|\s)hidden(\s|$)/);
    expect(box.querySelector("div")?.className).toContain("call-start-compact]]:h-14");
    expect(screen.queryByTestId("inbox-desk-call")).toBeNull();
  });

  it("no greyed button where calls cannot start", async () => {
    state({ available: false, enabled: false });
    render(
      <MemoryRouter>
        <DeskCall home />
      </MemoryRouter>,
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId("home-desk-call")).toBeNull();
  });
});
