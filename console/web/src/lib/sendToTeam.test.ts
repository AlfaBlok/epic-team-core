import { describe, expect, it } from "vitest";
import { baseDomain, bookmarkletHref, parseCookieString, parseReceiveHash, patternForHost, patternFromInput, patternMatches } from "./sendToTeam";

describe("send to team", () => {
  it("turns what he types into a pattern that covers the site and its www", () => {
    expect(patternFromInput("leboncoin.fr")).toEqual({ pattern: "*.leboncoin.fr" });
    expect(patternFromInput("https://www.leboncoin.fr/ad/x")).toEqual({ pattern: "*.leboncoin.fr" });
    expect(patternFromInput("leboncoin.*")).toEqual({ pattern: "*.leboncoin.*" });
    expect(patternFromInput("*.x.com")).toEqual({ pattern: "*.x.com" });
    expect(patternFromInput("leboncoin")).toHaveProperty("error");
    expect(patternFromInput("*.com")).toHaveProperty("error");
    expect(patternFromInput("bad site.fr")).toHaveProperty("error");
  });
  it("matches hosts like the Team Browser does", () => {
    expect(patternMatches("*.leboncoin.*", "www.leboncoin.fr")).toBe(true);
    expect(patternMatches("*.leboncoin.*", "leboncoin.fr")).toBe(true);
    expect(patternMatches("*.leboncoin.fr", "www.leboncoin.fr")).toBe(true);
    expect(patternMatches("*.leboncoin.fr", "leboncoin.es")).toBe(false);
  });
  it("picks a waiting pattern for the host, else the site's own domain", () => {
    expect(patternForHost("www.leboncoin.fr", ["*.x.com", "*.leboncoin.*"])).toBe("*.leboncoin.*");
    expect(patternForHost("www.leboncoin.fr", [])).toBe("*.leboncoin.fr");
    expect(baseDomain("www.amazon.co.uk")).toBe("amazon.co.uk");
  });
  it("reads document.cookie into session cookies for the site's domain", () => {
    const c = parseCookieString("datadome=abc==; _pk=1; bad; =x", "www.leboncoin.fr");
    expect(c.map((x) => [x.name, x.value, x.domain, x.expires])).toEqual([
      ["datadome", "abc==", ".leboncoin.fr", -1],
      ["_pk", "1", ".leboncoin.fr", -1],
    ]);
  });
  it("carries the cookies only in the fragment, never the query", () => {
    const js = decodeURIComponent(bookmarkletHref("https://team.example").slice("javascript:".length));
    expect(js).toContain('"https://team.example/auth/receive#"');
    expect(js).not.toContain("?");
    expect(parseReceiveHash("#h=www.leboncoin.fr&c=a%3D1")).toEqual({ host: "www.leboncoin.fr", cookies: "a=1" });
    expect(parseReceiveHash("#c=a%3D1")).toBeUndefined();
  });
});
