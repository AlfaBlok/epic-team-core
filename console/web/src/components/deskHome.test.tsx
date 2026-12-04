// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { DeskHome, type DeskView } from "./deskHome";

// the owner's notes of 4 Dec: one business, its objective and key results, the fewest chapters, a Voice agents chapter
// with the front desk and the manager, her voice and pace picked, her learnings visible and editable, phone icons.
const view: DeskView = {
  tenant: "ws-1",
  business: "Acme",
  wheels: [
    {
      slug: "acme",
      name: "Acme",
      receptionist: "Clara",
      objective: { id: "man-the-phone", name: "Man the phone and WhatsApp" },
      keyResults: [
        { id: "missed-calls", name: "Missed calls, last 7 days", target: "0", current: "1", light: "red", note: "2 of 3 calls answered." },
        { id: "rating", name: "Callers' rating, out of 5", target: "over 4", current: null, light: "none" },
      ],
      agents: [
        { id: "acme-receptionist", role: "Front desk", name: "Recepcionista · Acme", does: "Answers every caller.", timeline: [{ at: null, what: "Each call: nothing new is added." }], tools: [{ name: "free_slots", ok: true }, { name: "send_invite", ok: false }], voice: { id: "EXAVITQu4vr4xnSDxMaL", speed: null }, learnings: [{ text: "Fridays close at two.", at: "2026-12-01", from: "call c1" }] },
        { id: "desk-manager", role: "Desk manager", name: "Team desk manager", does: "The one you talk to.", timeline: [], tools: [{ name: "read_card", ok: true }] },
      ],
    },
  ],
  recording: { version: "v1", review: "A legal review comes first.", rules: [{ id: "say-it", rule: "She says she is an AI.", state: "on" }] },
};
const clinic = { tenant: "ws-1", slug: "acme", clinic: "Acme", city: "Barcelona", receptionist: "Clara", lang: "en", madeUp: false, tabs: [], chapters: "/api/tenants/ws-1/clinic/chapters", callLink: "https://example.com/call" };

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("EpicDesk's own screen", () => {
  it("leads with the business, its one call, its objective's key results and four chapters", async () => {
    const sent: { url: string; body?: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: string, o?: RequestInit) => {
        sent.push({ url: String(u), body: o?.body as string | undefined });
        return new Response(JSON.stringify(String(u).endsWith("/desk") ? view : { ok: true }), { status: 200 });
      }),
    );
    render(
      <MemoryRouter>
        <DeskHome clinic={clinic} world="ws-1" />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByTestId("desk-answer").textContent).toBe("Clara missed 1 call this week."));
    expect(screen.getByTestId("desk-call").getAttribute("href")).toBe("https://example.com/call");
    expect(screen.getByTestId("desk-objective").textContent).toContain("Man the phone and WhatsApp");
    expect(screen.getByTestId("desk-kr-missed-calls").textContent).toContain("target 0");
    expect([...screen.getByTestId("desk-chapters").querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Inbox", "Voice agents", "Customers", "Calls"]);
    fireEvent.click(screen.getByTestId("desk-chapter-voice"));
    expect(screen.getByTestId("desk-diagram")).toBeTruthy();
    expect(screen.getByTestId("desk-agent-front").textContent).toContain("Her tools: 1 of 2 working");
    expect(screen.getByTestId("desk-learnings").textContent).toContain("Fridays close at two.");
    // her pace: one press, one save
    fireEvent.click(screen.getByRole("radio", { name: "Faster" }));
    await waitFor(() => expect(sent.some((x) => x.url.endsWith("/tenants/ws-1/desk/acme/voice") && x.body === JSON.stringify({ speed: 1.1 }))).toBe(true));
    // her learnings: edit, add a line, save the whole list
    fireEvent.click(screen.getByTestId("desk-learnings-edit"));
    fireEvent.click(screen.getByTestId("desk-learnings-add"));
    fireEvent.change(screen.getByLabelText("Learning 2"), { target: { value: "Parking on Aribau." } });
    fireEvent.click(screen.getByTestId("desk-learnings-save"));
    await waitFor(() => expect(sent.some((x) => x.url.endsWith("/desk/acme/learnings") && x.body === JSON.stringify({ lines: ["Fridays close at two.", "Parking on Aribau."] }))).toBe(true));
    expect(screen.getByTestId("desk-recording").textContent).toContain("She says she is an AI.");
  });
});
