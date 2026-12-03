import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDb, type DB } from "../src/db.js";
import { createAuth, hashPassword } from "../src/auth/identity.js";

/**
 * One tap into a workspace. GET /api/access/open/<ws> is a page (no side effect) whose script joins and
 * switches with the app's own POSTs; signed out it sends the browser to sign in and back; a member session of a
 * customer world may open it too.
 */
const OUTSIDE = "203.0.113.7";
let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "console-open-ws-"));
  const db: DB = openDb(path.join(dir, "console.db"));
  const app = createApp(db, { auth: "on", read: { reposRoot: dir, seatsFile: path.join(dir, "seats.json"), listThreads: async () => [] } });
  db.prepare("INSERT OR IGNORE INTO tenants (id, name, skin, plan, created_at) VALUES (?, ?, 'team', 'internal', ?)").run("et-clinic-1", "A clinic", new Date().toISOString());
  const auth = createAuth(db);
  const id = auth.addMember({ email: "c@example.com", tenant: "et-clinic-1", role: "owner" });
  db.prepare("UPDATE users SET pw_hash = ? WHERE id = ?").run(hashPassword("correct horse battery"), id);
  const req = async (method: string, url: string, o: { headers?: Record<string, string>; body?: unknown } = {}) => {
    const headers: Record<string, string> = { ...(o.headers ?? {}) };
    if (o.body !== undefined) headers["content-type"] = "application/json";
    return app.request(url, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) }, { incoming: { socket: { remoteAddress: OUTSIDE } } });
  };
  cleanup = () => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { req };
}

describe("GET /api/access/open/<workspace>", () => {
  it("signed out: a browser goes to sign in and comes back", async () => {
    const { req } = setup();
    const r = await req("GET", "/api/access/open/et-clinic-1", { headers: { accept: "text/html" } });
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("/login?next=%2Fapi%2Faccess%2Fopen%2Fet-clinic-1");
  });

  it("signed in: the page joins and switches by script, and itself changes nothing", async () => {
    const { req } = setup();
    const lg = await req("POST", "/api/access/login", { body: { email: "c@example.com", password: "correct horse battery", tenant: "et-clinic-1" } });
    const cookie = (lg.headers.get("set-cookie") ?? "").split(";")[0];
    const r = await req("GET", "/api/access/open/et-clinic-1", { headers: { cookie, accept: "text/html" } });
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain('"et-clinic-1"');
    expect(html).toContain("/api/access/switch");
    expect(html).toContain("/join");
    expect((await req("GET", "/api/access/open/BAD..id", { headers: { cookie } })).status).toBe(404);
  });
});
