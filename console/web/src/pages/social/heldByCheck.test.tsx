// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { api } from "@/api";
import type { HeldItem } from "@/api/types";
import { HeldByCheck, heldWhat } from "./HeldByCheck";

// the posts the pre-send check held show on the Pipeline board, with their reason and Release.
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const H: HeldItem[] = [
  { id: 340, world: "home", site: "reddit", account: "u/sam", action: "social_reply", text: "Try it at example.com", reason: '"try it at example.com" is a link in a reply.', kind: "reply_link", at: "2026-11-29T01:00:00.000Z", test: false, campaign: "notes-social" },
  { id: 331, world: "home", site: "linkedin", account: "LinkedIn page notes", action: "social_post", text: "Notes is live.", reason: "The item is for Notes but goes out from another page.", kind: "wrong_product", at: "2026-11-28T15:33:20.974Z", test: true, campaign: "notes-campaign" },
];

describe("Held by the check on the board", () => {
  it("lists each held item with its words, channel, account, reason and when", async () => {
    vi.spyOn(api, "listHeld").mockResolvedValue(H);
    render(<HeldByCheck />);
    const box = await screen.findByTestId("held-by-check");
    expect(within(box).getByText("Held by the check · 2")).toBeTruthy();
    const rows = within(box).getAllByTestId("held-item");
    expect(rows[0].textContent).toContain("Reply on Reddit");
    expect(rows[0].textContent).toContain("u/sam");
    expect(rows[0].textContent).toContain("Try it at example.com");
    expect(rows[0].textContent).toContain("Link in a reply:");
    expect(rows[0].textContent).toContain("2026-11-29 01:00 UTC");
    expect(within(rows[1]).getByText("Test")).toBeTruthy();
  });
  it("a campaign's tab shows only its own items", async () => {
    vi.spyOn(api, "listHeld").mockResolvedValue(H);
    render(<HeldByCheck campaign="notes-campaign" />);
    const box = await screen.findByTestId("held-by-check");
    expect(within(box).getAllByTestId("held-item")).toHaveLength(1);
  });
  it("Release asks once, then releases and takes the item off", async () => {
    vi.spyOn(api, "listHeld").mockResolvedValue(H);
    const rel = vi.spyOn(api, "releaseHeld").mockResolvedValue(undefined);
    render(<HeldByCheck />);
    const row = (await screen.findAllByTestId("held-item"))[0];
    fireEvent.click(within(row).getByRole("button", { name: "Release" }));
    fireEvent.click(within(row).getByRole("button", { name: "Yes, release" }));
    await vi.waitFor(() => expect(screen.getAllByTestId("held-item")).toHaveLength(1));
    expect(rel).toHaveBeenCalledWith("home", 340);
  });
  it("nothing held: nothing shows", async () => {
    vi.spyOn(api, "listHeld").mockResolvedValue([]);
    const { container } = render(<HeldByCheck />);
    await new Promise((r) => setTimeout(r, 20));
    expect(container.textContent).toBe("");
  });
  it("names posts, replies and messages from the act", () => {
    expect([heldWhat("x_post"), heldWhat("social_reply"), heldWhat("reddit_dm_reply")]).toEqual(["Post", "Reply", "Message"]);
  });
});
