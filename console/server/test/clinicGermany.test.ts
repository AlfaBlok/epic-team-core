// clinic records on their own server: the lean server answers only its own paths, the main console hands every clinic route on.
import { describe, expect, it } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { Hono } from "hono";
import { clinicDb, counts, createClinicServer } from "../src/clinicServer.js";
import { clinicDeFromEnv, mirrorPlans, mountClinicForward } from "../src/clinicForward.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "clinic-de-"));

describe("clinic server in Germany", () => {
  const dir = tmp();
  const db = clinicDb(path.join(dir, "clinic.db"));
  const s = createClinicServer({ db, clinicsDir: () => path.join(dir, "clinics"), key: async () => undefined, send: async () => ({ ok: true }) as any });
  it("answers health on both ports and names itself", async () => {
    for (const app of [s.public]) {
      const r = await app.request("/api/health");
      expect(r.status).toBe(200);
      expect(r.headers.get("x-clinic-host")).toBe("epic-clinic-de");
    }
  });
  it("public port: no staff view, no checkout", async () => {
    expect((await s.public.request("/api/clinic-demo/calls")).status).toBe(404);
    expect((await s.public.request("/api/public/clinic/harbour-dental-demo/checkout", { method: "POST" })).status).toBe(404);
    expect((await s.public.request("/api/public/clinic/harbour-dental-demo/start")).status).toBe(404);
    expect((await s.public.request("/api/inbox")).status).toBe(404);
  });
  it("staff port: no public page, takes the plans production hands over", async () => {
    expect((await s.staff.request("/api/public/clinic/x1/trial")).status).toBe(404);
    const r = await s.staff.request("/api/clinic-de/plans", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify([{ subscription: "sub_test", slug: "cork-test", status: "trialing", started_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", nope: 1 }, { slug: "no-sub" }]) });
    expect(r.status).toBe(200);
    const w = (await (await s.staff.request("/api/clinic-de/where")).json()) as { counts: Record<string, number> };
    expect(w.counts.clinic_plans).toBe(1);
    expect(counts(db).clinic_calls).toBe(0);
  });
  it("staff port answers the meter's ended calls, times only; the public port never", async () => {
    db.prepare("INSERT INTO clinic_calls (id, slug, started_at, visitor, kind, ended_at, transcript) VALUES ('cc_m', 'cork-test', '2026-12-03T10:00:00.000Z', 'v', 'reception', '2026-12-03T10:02:10.000Z', '[\"hola\"]')").run();
    expect((await s.public.request("/api/clinic-de/minutes?since=2026-12-01T00:00:00Z")).status).toBe(404);
    expect((await s.staff.request("/api/clinic-de/minutes")).status).toBe(400);
    const r = await s.staff.request("/api/clinic-de/minutes?since=2026-12-01T00:00:00Z");
    expect(r.status).toBe(200);
    const j = (await r.json()) as { calls: Record<string, unknown>[] };
    expect(j.calls).toEqual([{ id: "cc_m", slug: "cork-test", kind: "reception", startedAt: "2026-12-03T10:00:00.000Z", endedAt: "2026-12-03T10:02:10.000Z" }]);
    db.prepare("DELETE FROM clinic_calls WHERE id = 'cc_m'").run();
  });
  it("staff port answers the clinic views", async () => {
    const r = await s.staff.request("/api/clinic-demo/calls");
    expect(r.status).toBe(200);
  });
});

describe("production hands clinic routes to Germany", () => {
  it("is off without both addresses", () => {
    expect(clinicDeFromEnv({})).toBeUndefined();
    expect(clinicDeFromEnv({ CONSOLE_CLINIC_DE_PUBLIC: "http://127.0.0.1:8790/", CONSOLE_CLINIC_DE_STAFF: "http://127.0.0.1:8791" })).toEqual({ public: "http://127.0.0.1:8790", staff: "http://127.0.0.1:8791" });
  });
  it("forwards public and staff routes, keeps the checkout, tells the CRM of a trial open", async () => {
    const seen: { url: string; method: string; ip: string | null; body?: string }[] = [];
    const fake = (async (u: string, init: RequestInit) => {
      seen.push({ url: u, method: String(init.method), ip: new Headers(init.headers).get("cf-connecting-ip"), ...(init.body ? { body: new TextDecoder().decode(init.body as ArrayBuffer) } : {}) });
      return new Response("ok", { status: 200, headers: { "x-clinic-host": "epic-clinic-de" } });
    }) as unknown as typeof fetch;
    const opened: string[] = [];
    const api = new Hono();
    mountClinicForward(api, { public: "http://de:1", staff: "http://de:2" }, { fetch: fake, onTrialOpen: (slug, o) => opened.push(`${slug}:${o.test}`) });
    api.post("/public/clinic/:slug/checkout", (c) => c.text("here"));
    api.get("/clinic-demo/calls", (c) => c.text("local"));
    const app = new Hono().route("/api", api);
    const r1 = await app.request("/api/public/clinic/cork-a/calls/cc_1/end", { method: "POST", headers: { "cf-connecting-ip": "1.2.3.4" }, body: '{"transcript":[]}' });
    expect(r1.headers.get("x-clinic-host")).toBe("epic-clinic-de");
    expect(seen[0]).toMatchObject({ url: "http://de:1/api/public/clinic/cork-a/calls/cc_1/end", method: "POST", ip: "1.2.3.4", body: '{"transcript":[]}' });
    expect(await (await app.request("/api/clinic-demo/calls")).text()).toBe("ok");
    expect(seen[1]!.url).toBe("http://de:2/api/clinic-demo/calls");
    expect(await (await app.request("/api/public/clinic/cork-a/checkout", { method: "POST" })).text()).toBe("here");
    expect(seen.length).toBe(2);
    // the Start link stays here too (payments)
    expect((await app.request("/api/public/clinic/cork-a/start")).status).toBe(404);
    expect(seen.length).toBe(2);
    await app.request("/api/public/clinic/cork-a/trial?k=abc&t=test");
    expect(seen[2]!.url).toBe("http://de:1/api/public/clinic/cork-a/trial?k=abc&t=test");
    expect(opened).toEqual(["cork-a:true"]);
    await app.request("/api/public/carta/ABC123");
    expect(seen[3]!.url).toBe("http://de:1/api/public/carta/ABC123");
  });
  it("answers 503 when Germany does not answer, writing nothing here", async () => {
    const api = new Hono();
    mountClinicForward(api, { public: "http://de:1", staff: "http://de:2" }, { fetch: (async () => { throw new Error("refused"); }) as unknown as typeof fetch });
    api.get("/public/clinic/:slug/llamada", (c) => c.text("local"));
    const r = await new Hono().route("/api", api).request("/api/public/clinic/cork-a/llamada");
    expect(r.status).toBe(503);
  });
  it("mirrors the plans once per change", async () => {
    const db = clinicDb(path.join(tmp(), "p.db"));
    db.exec("CREATE TABLE clinic_plans (slug TEXT PRIMARY KEY, state TEXT)");
    db.prepare("INSERT INTO clinic_plans VALUES ('a', 'on')").run();
    const posts: string[] = [];
    const fake = (async (_u: string, init: RequestInit) => { posts.push(String(init.body)); return new Response("{}", { status: 200 }); }) as unknown as typeof fetch;
    const stop = mirrorPlans(db, { public: "p", staff: "http://de:2" }, { fetch: fake, everyMs: 5 });
    await new Promise((r) => setTimeout(r, 40));
    stop();
    expect(posts).toEqual(['[{"slug":"a","state":"on"}]']);
  });
});
