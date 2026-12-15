// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { hookLinks } from "./linkGuard";

// The owner (vn_350b3c30, 15 Dec): "The back button disappeared from the UX. I need it back." A link tapped while a note
// or call was on pushed a bare {} step, which the top bar's back arrow read as the first screen.
describe("a link tapped during a note keeps the router's step count", () => {
  let unhook: () => void = () => {};
  afterEach(() => {
    unhook();
    document.body.innerHTML = "";
  });

  it("pushes idx + 1 with a key, so the back arrow stays", () => {
    window.history.replaceState({ usr: null, key: "a", idx: 2 }, "", "/inbox");
    unhook = hookLinks(window, { busy: () => true, open: () => {} });
    const a = document.createElement("a");
    a.setAttribute("href", "/sets/team-goal?tab=context");
    document.body.appendChild(a);
    a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    expect(window.location.pathname).toBe("/sets/team-goal");
    const st = window.history.state as { idx: number; key: string };
    expect(st.idx).toBe(3);
    expect(typeof st.key).toBe("string");
  });
});
