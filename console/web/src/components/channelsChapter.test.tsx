// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ChannelsChapterTab } from "./ChannelsChapter";

/** the Channels chapter answers first (on and green), draws every channel, then one row each. */
describe("ChannelsChapterTab", () => {
  it("shows the answer, a stop and a row per channel, with on, account, status and measure", () => {
    render(
      <ChannelsChapterTab
        chapter={{
          file: "docs/campaigns/epic-907/channels.json",
          born: true,
          on: 2,
          green: 1,
          rows: [
            { key: "x", name: "X", on: true, why: "posts live", account: "@example", state: "green", status: "Signed in and posting", measure: "3 posts live: 120 views", posts: 3 },
            { key: "reddit", name: "Reddit", on: true, why: "named in the plan", account: null, state: "amber", status: "On, no account yet", measure: "No post yet", posts: 0 },
            { key: "email", name: "Email", on: false, why: "not switched on yet", account: null, state: "off", status: "Off", measure: "Not measured: off", posts: 0 },
          ],
        }}
      />,
    );
    expect(screen.getByTestId("channels-answer").textContent).toContain("2 of 3 channels on, 1 green");
    expect(screen.getAllByTestId("channels-stop").map((e) => e.getAttribute("data-state"))).toEqual(["green", "amber", "off"]);
    const rows = screen.getAllByTestId("channels-row");
    expect(rows[0].textContent).toContain("@example");
    expect(rows[0].textContent).toContain("3 posts live: 120 views");
    expect(rows[1].textContent).toContain("On: named in the plan");
    expect(rows[2].getAttribute("data-on")).toBe("no");
  });
  it("says so when the chapter is not readable", () => {
    render(<ChannelsChapterTab chapter={undefined} />);
    expect(screen.getByTestId("channels-chapter-none")).toBeTruthy();
  });
});
