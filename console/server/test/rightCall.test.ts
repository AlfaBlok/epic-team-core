/**
 * A console API refusal of a wrong call names the right call (outside the team tools).
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Hono } from "hono";
import { bodyRefusal, loginRefusal, nearRoutes, noRouteRefusal } from "../src/rightCall.js";

const runPatch = z.object({ outcome: z.enum(["progressed", "blocked", "monitoring", "idle", "failed"]), summary: z.string().max(20) }).strict();

describe("bodyRefusal", () => {
  it("a finishing report with outcome review is told outcome progressed", () => {
    const p = runPatch.safeParse({ outcome: "review", summary: "ok" });
    expect(p.success).toBe(false);
    const m = bodyRefusal(p.success ? [] : p.error.issues);
    expect(m).toMatch(/^invalid request body: outcome is one of "progressed", "blocked"/);
    expect(m).toMatch(/not "review"/);
    expect(m).toMatch(/Right call: send it again with outcome "progressed"/);
  });

  it("an outcome word nobody meant gets the four meanings", () => {
    const p = runPatch.safeParse({ outcome: "maybe", summary: "ok" });
    expect(bodyRefusal(p.success ? [] : p.error.issues)).toMatch(/"monitoring" with nextCheckAt/);
  });

  it("an unknown key is told to leave it out, a long text to link a file", () => {
    const p = runPatch.safeParse({ outcome: "failed", summary: "x".repeat(30), note: 1 });
    const m = bodyRefusal(p.success ? [] : p.error.issues);
    expect(m).toMatch(/leave out "note"/);
    expect(m).toMatch(/summary at most 20 characters \(put the long part in a file and link it\)/);
  });

  it("keeps a lead of its own (invalid worker)", () => {
    const p = z.object({ ticket: z.string() }).safeParse({});
    expect(bodyRefusal(p.success ? [] : p.error.issues, "invalid worker")).toMatch(/^invalid worker: ticket: Required\. Right call: send it again with ticket fixed as above\.$/);
  });
});

describe("loginRefusal", () => {
  it("names the console link an agent calls with no token", () => {
    expect(loginRefusal("/api/notify/whatsapp/reply")).toMatch(/Right call: an agent on a team server calls http:\/\/127\.0\.0\.1:18750\/api\/notify\/whatsapp\/reply/);
  });
});

describe("noRouteRefusal", () => {
  const routes = [
    { method: "GET", path: "/api/voice/calls" },
    { method: "GET", path: "/api/voice/calls/:id/transcript" },
    { method: "PATCH", path: "/api/runs/:id" },
    { method: "GET", path: "/api/runs/:id" },
    { method: "GET", path: "/api/objectives" },
  ];

  it("names the nearest routes for the same method", () => {
    expect(noRouteRefusal("GET", "/api/calls", routes)).toBe("no route GET /api/calls. Right call: GET /api/voice/calls, GET /api/voice/calls/:id/transcript");
  });

  it("with nothing near, names worker-rules", () => {
    expect(noRouteRefusal("GET", "/api/zzz", routes)).toMatch(/Right call: GET \/api\/worker-rules/);
  });

  it("nearRoutes ignores ids and numbers", () => {
    expect(nearRoutes("/api/run/run_123", routes.map((r) => r.path))).toEqual(["/api/runs/:id"]);
  });

  it("an app's catch-all answers with it", async () => {
    const api = new Hono();
    api.get("/objectives", (c) => c.json({}));
    api.all("*", (c) => c.json({ error: { code: "not_found", message: noRouteRefusal(c.req.method, c.req.path, api.routes.map((r) => ({ method: r.method, path: `/api${r.path}` }))) } }, 404));
    const app = new Hono().route("/api", api);
    const r = await app.request("/api/objective");
    expect(r.status).toBe(404);
    expect((await r.json()).error.message).toBe("no route GET /api/objective. Right call: GET /api/objectives");
  });
});
