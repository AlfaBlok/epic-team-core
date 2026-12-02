// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { OnboardingCall } from "./onboardingCall";
import { useOnboardingLeads } from "@/lib/onboardingLeads";

function Leads() {
  return <i data-testid="leads">{String(useOnboardingLeads())}</i>;
}

// (call_910685a3: "we should kind of guide the user towards a button at the beginning"): a new workspace's Home
// leads to one Call while it has no objective of its own; after that the panel is gone. (the owner, 29 Nov: "I have the
// team desk manager, and I have the objective manager"): that Call is its Team desk manager, on the desk's own call routes.

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const stubState = (s: Record<string, unknown>) => {
  const seen: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => (seen.push(String(url)), new Response(JSON.stringify(s), { status: 200, headers: { "content-type": "application/json" } }))));
  return seen;
};

describe(" the onboarding call on a new workspace's Home", () => {
  it("due: one Call button, the Team desk manager, on the workspace's own desk call routes", async () => {
    const seen = stubState({ available: true, enabled: true, onboarding: { due: true, next: "objective" }, limits: { monthCapUsd: 5, callMaxMin: 60 } });
    render(
      <>
        <Leads />
        <OnboardingCall world="et-ana-1" />
      </>,
    );
    const b = await screen.findByTestId("call-start-compact");
    // it leads: the pay note and Connect GitHub wait under it while it shows
    await waitFor(() => expect(screen.getByTestId("leads").textContent).toBe("true"));
    expect(b.getAttribute("aria-label")).toBe("Call the Team desk manager");
    // one of his two people (sidebar_edge_check --calls reads data-call-to): never a third
    expect(b.getAttribute("data-call-to")).toBe("desk");
    expect(screen.getByTestId("onboarding-call").textContent).toContain("Start with a call");
    expect(screen.getByTestId("onboarding-call-answer").textContent).toContain("as long as you like");
    expect(seen).toContain("/api/tenants/et-ana-1/desk/voice/state");
    expect(seen.some((u) => u.includes("/onboarding/voice"))).toBe(false);
  });

  it("objective written, Bitwarden not given: the same Call, for their Bitwarden, password theirs", async () => {
    stubState({ available: true, enabled: true, onboarding: { due: true, next: "bitwarden" }, limits: { monthCapUsd: 5, callMaxMin: 60 } });
    render(<OnboardingCall world="et-ana-1" />);
    await screen.findByTestId("call-start-compact");
    await waitFor(() => expect(screen.getByTestId("onboarding-call").textContent).toContain("Give your workspace its Bitwarden"));
    expect(screen.getByTestId("onboarding-call-answer").textContent).toContain("Your master password stays yours");
  });

  it("not due (its first objective is written) or no call here: nothing at all", async () => {
    stubState({ available: true, enabled: true });
    const { container } = render(
      <div data-testid="box">
        <OnboardingCall world="et-ana-1" />
      </div>,
    );
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByTestId("box").innerHTML).toBe("");
    expect(container.textContent).toBe("");
    cleanup();
    stubState({ available: false, enabled: false, due: true });
    const r2 = render(<OnboardingCall world="et-ana-1" />);
    await new Promise((r) => setTimeout(r, 20));
    expect(r2.container.innerHTML).toBe("");
  });
});
