// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { applyDeskHead, DESK_HEAD } from "@/components/deskAppHead";

// a clinic workspace's head is EpicDesk's (Add to Home Screen names it EpicDesk), and every other one gets EpicTeam's back
describe("applyDeskHead", () => {
  it("swaps the manifest, title, touch icon and favicon to EpicDesk and puts them back", () => {
    document.head.innerHTML = `<link rel="manifest" href="/manifest.webmanifest"><meta name="apple-mobile-web-app-title" content="EpicTeam"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><link rel="icon" href="/favicon.svg" type="image/svg+xml">`;
    document.title = "EpicTeam";
    const undo = applyDeskHead();
    expect(document.querySelector('link[rel="manifest"]')!.getAttribute("href")).toBe(DESK_HEAD.manifest);
    expect(document.querySelector('meta[name="apple-mobile-web-app-title"]')!.getAttribute("content")).toBe("EpicDesk");
    expect(document.querySelector('link[rel="apple-touch-icon"]')!.getAttribute("href")).toBe(DESK_HEAD.touch);
    expect(document.title).toBe("EpicDesk");
    undo();
    expect(document.querySelector('link[rel="manifest"]')!.getAttribute("href")).toBe("/manifest.webmanifest");
    expect(document.querySelector('link[rel="icon"]')!.getAttribute("type")).toBe("image/svg+xml");
    expect(document.title).toBe("EpicTeam");
  });
});

// EpicDesk's own app address is EpicDesk whatever the workspace
describe("onDeskHost", () => {
  it("knows EpicDesk's app address and nothing else", async () => {
    const { onDeskHost } = await import("@/components/deskAppHead");
    expect(onDeskHost("cloud.epicdesk.app")).toBe(true);
    expect(onDeskHost("cloud.epicteam.app")).toBe(false);
    expect(onDeskHost("epicdesk.app.evil.com")).toBe(false);
  });
});
