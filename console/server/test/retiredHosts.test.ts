// a moved site's old address is never shown on the new one.
import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { gzipSync } from "node:zlib";
import { renamer, retiredHosts, retiredLinks } from "../src/auth/retiredHosts.js";

const env = {
  CONSOLE_CUSTOMER_HOSTS: "cloud.example.net=team social.example.net=social",
  CONSOLE_TEAM_URL: "https://team.example.com",
  CONSOLE_SOCIAL_URL: "https://social.example.com",
  CONSOLE_SOCIAL_HOSTS: "social.example.com",
  CONSOLE_SOCIAL_MOVED_TO: "social.example.net",
  CONSOLE_TEAM_MOVED_TO: "cloud.example.net",
} as NodeJS.ProcessEnv;

describe("retired hosts", () => {
  it("pairs each old site with its product's customer site", () => {
    const pairs = new Map(retiredHosts(env));
    expect(pairs.get("team.example.com")).toBe("cloud.example.net");
    expect(pairs.get("social.example.com")).toBe("social.example.net");
    expect(pairs.has("cloud.example.net")).toBe(false);
  });
  it("is off when nothing moved", () => {
    expect(retiredHosts({ ...env, CONSOLE_TEAM_MOVED_TO: "", CONSOLE_SOCIAL_MOVED_TO: "" })).toEqual([]);
  });
  it("renames whole host names only", () => {
    const r = renamer([["team.example.com", "cloud.example.net"]]);
    expect(r('{"url":"https://team.example.com/steps/x?a=1","t":"runs on team.example.com."}')).toBe('{"url":"https://cloud.example.net/steps/x?a=1","t":"runs on cloud.example.net."}');
    expect(r("myteam.example.com, team.example.com.example, team.example.com-x")).toBe("myteam.example.com, team.example.com.example, team.example.com-x");
    expect(r("a\u0040team.example.com")).toBe("a\u0040team.example.com");
    expect(r("https:\\/\\/TEAM.example.com\\/x")).toBe("https:\\/\\/cloud.example.net\\/x");
  });
  it("rewrites JSON on a customer site only", async () => {
    const app = new Hono();
    app.use("*", retiredLinks(env));
    app.get("/x", (c) => c.json({ url: "https://team.example.com/inbox", s: "https://social.example.com/performance" }));
    app.get("/t", (c) => c.text("https://team.example.com/"));
    app.get("/z", () => new Response(new Uint8Array(gzipSync(Buffer.from('{"u":"https://team.example.com/x"}'))), { headers: { "Content-Type": "application/json", "Content-Encoding": "gzip", ETag: '"k"' } }));
    const on = await app.request("http://cloud.example.net/x", { headers: { host: "cloud.example.net" } });
    expect(await on.json()).toEqual({ url: "https://cloud.example.net/inbox", s: "https://social.example.net/performance" });
    const off = await app.request("http://team.example.com/x", { headers: { host: "team.example.com" } });
    expect((await off.json()).url).toBe("https://team.example.com/inbox");
    const text = await app.request("http://cloud.example.net/t", { headers: { host: "cloud.example.net" } });
    expect(await text.text()).toBe("https://team.example.com/");
    const packed = await app.request("http://cloud.example.net/z", { headers: { host: "cloud.example.net" } });
    expect(packed.headers.get("Content-Encoding")).toBeNull();
    expect(packed.headers.get("ETag")).toBeNull();
    expect(await packed.json()).toEqual({ u: "https://cloud.example.net/x" });
  });
});
