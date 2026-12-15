import { describe, expect, it } from "vitest";
import { goalLabels } from "@/lib/goalFilter";

// (the owner 15 Dec): the Inbox filter labels show only the project word; two objectives of one project show both whole.
describe("goalLabels", () => {
  it("shows only the word before the colon", () => {
    const l = goalLabels(["Home: Buy a flat", "Health: Sleep well", "Admin: File the papers", "Other"]);
    expect([...l.values()]).toEqual(["Home", "Health", "Admin", "Other"]);
  });
  it("keeps both whole names when two objectives share a project", () => {
    const l = goalLabels(["Shop: Open the shop", "Shop: Grow the shop", "Home: Buy a flat"]);
    expect(l.get("Shop: Open the shop")).toBe("Shop: Open the shop");
    expect(l.get("Shop: Grow the shop")).toBe("Shop: Grow the shop");
    expect(l.get("Home: Buy a flat")).toBe("Home");
  });
});
