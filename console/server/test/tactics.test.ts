import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createTactics, judge, TACTICS_FILE } from "../src/tactics.js";

// the Tactics chapter: one file, each product seeing the tactics that name it.

describe("tactics chapter", () => {
  it("judges each need from the live state: signed in and not stopped is possible now, a missing account is not", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "tactics-"));
    const state = { social: { status: { x: { session: { session: "ok" }, handle: "@sam", halted: null } } }, health: { egress: { egresses: { phone: { state: "online" } } } } };
    const ok = judge({ id: "a", name: "A", behaviour: "b", products: ["Product A"], acts: [], knowHow: [], needs: [{ kind: "account", what: "X", check: "session:x" }, { kind: "connectivity", what: "Phone", check: "egress:laptop|phone" }] }, state, root);
    expect(ok.now).toBe("yes");
    expect(ok.needs[1].why).toBe("his phone online");
    const no = judge({ id: "b", name: "B", behaviour: "b", products: ["Product B"], acts: [], knowHow: [], needs: [{ kind: "account", what: "Meta", check: "missing", note: "waits on your answer" }, { kind: "yes", what: "His yes", check: "yes" }] }, state, root);
    expect(no.now).toBe("no");
    expect(no.reason).toContain("waits on your answer");
    const part = judge({ id: "c", name: "C", behaviour: "b", products: ["Product B"], acts: [], knowHow: [], needs: [{ kind: "yes", what: "His yes", check: "yes" }] }, state, root);
    expect(part.now).toBe("partly");
  });

  it("serves one product's tactics and reads the Team Browser once per 10 minutes", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "tactics-"));
    fs.mkdirSync(path.join(root, "docs/engine"), { recursive: true });
    fs.writeFileSync(path.join(root, TACTICS_FILE), JSON.stringify({ chapter: "c", tactics: [
      { id: "x-post", name: "Posts on X", behaviour: "b", products: ["Product A"], acts: [], knowHow: [{ line: "l", source: "s" }], needs: [{ kind: "account", what: "X", check: "session:x" }] },
      { id: "cold-email", name: "Cold email", behaviour: "b", products: ["Product B"], acts: [], knowHow: [], needs: [{ kind: "yes", what: "yes", check: "yes" }] },
    ] }));
    let calls = 0;
    const fetchImpl = (async (url: string) => {
      calls++;
      const body = String(url).endsWith("social_status") ? { status: { x: { session: { session: "ok" }, handle: "@Z" } } } : { egress: { egresses: {} } };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    const t = createTactics({ homeDir: () => root, browser: () => ({ url: "http://tb", headers: {} }), fetchImpl });
    const social = (await t.view("Product A"))!;
    expect(social.tactics.map((x) => [x.id, x.now])).toEqual([["x-post", "yes"]]);
    expect(social.reachable).toBe(true);
    const leads = (await t.view("Product B"))!;
    expect(leads.tactics.map((x) => x.id)).toEqual(["cold-email"]);
    expect(calls).toBe(2);
  });

  it("with no Team Browser it still answers, every live check missing", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "tactics-"));
    fs.mkdirSync(path.join(root, "docs/engine"), { recursive: true });
    fs.writeFileSync(path.join(root, TACTICS_FILE), JSON.stringify({ tactics: [{ id: "x-post", name: "Posts on X", behaviour: "b", products: ["Product A"], acts: [], knowHow: [], needs: [{ kind: "account", what: "X", check: "session:x" }] }] }));
    const t = createTactics({ homeDir: () => root, browser: () => undefined });
    const v = (await t.view("product-a"))!;
    expect(v.reachable).toBe(false);
    expect(v.tactics.find((x) => x.id === "x-post")?.now).toBe("no");
  });
});
