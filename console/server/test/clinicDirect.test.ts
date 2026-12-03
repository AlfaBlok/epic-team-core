// the clinic address: clinic calls go straight to the clinic records server, around the main web server.
import { afterEach, describe, expect, it } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { clinicDb, createClinicServer } from "../src/clinicServer.js";
import { ELEVEN_CLIENT, LIBSAMPLERATE, LIB_FILES, clinicCallBase, clinicCallOrigin, clinicFonts, clinicPayOrigin, directPath, pageAliases, voiceLib } from "../src/clinicDirect.js";
import { GOOGLE_FONTS, PAGE_CSS, callScript } from "../src/clinicDemo.js";
import { brandHead } from "../src/clinicBrand.js";
import { twoSidedPage } from "../src/clinicBoss.js";
import { activationPage } from "../src/clinicPlan.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "clinic-direct-"));
const ORIGIN = "https://clinic.example.com";
const SITE = "https://example.com";

describe("the clinic address", () => {
  afterEach(() => {
    delete process.env.CLINIC_CALL_ORIGIN;
  });
  it("is read only as a plain https origin", () => {
    expect(clinicCallOrigin({ CLINIC_CALL_ORIGIN: "https://clinic.example.com/" })).toBe(ORIGIN);
    expect(clinicCallOrigin({ CLINIC_CALL_ORIGIN: "javascript:alert(1)" })).toBe("");
    expect(clinicCallOrigin({ CLINIC_CALL_ORIGIN: "https://x.app/path" })).toBe("");
    expect(clinicCallOrigin({})).toBe("");
    expect(clinicCallBase("/api/public/clinic/", {})).toBe("/api/public/clinic/");
    expect(clinicCallBase("/api/public/clinic/", { CLINIC_CALL_ORIGIN: ORIGIN })).toBe(`${ORIGIN}/api/public/clinic/`);
  });
  it("a clinic page's call script posts the call, its tools and its end with the transcript to the clinic address", () => {
    process.env.CLINIC_CALL_ORIGIN = ORIGIN;
    const s = callScript("cork-a", "/calls", ["free_slots"], "Aoife");
    expect(s).toContain(`const base = "${ORIGIN}/api/public/clinic/" + SLUG;`);
    // the follow-up page link comes back relative and is read on the clinic address
    expect(s).toContain("new URL(s.trace, new URL(base, location.href)).href");
    // an explicit base (the Catalan intake on production) is kept as it is
    expect(callScript("", "/calls", [], "Núria", "", { base: "/api/public/agent-catala" })).toContain('const base = "/api/public/agent-catala" + SLUG;');
  });
  it("the payment page's Start is a link to the one checkout on the public site, even on the clinic address", () => {
    expect(clinicPayOrigin({ CLINIC_HOME_URL: "https://site.example.com" })).toBe("https://site.example.com");
    expect(clinicPayOrigin({ CLINIC_HOME_URL: "https://site.example.com/clinic/" })).toBe("https://site.example.com");
    expect(clinicPayOrigin({ CLINIC_HOME_URL: "javascript:alert(1)" })).toBe("");
    expect(clinicPayOrigin({})).toBe("");
    const cl = { slug: "cork-a", clinic: "Cork A", lang: "en" };
    expect(activationPage(cl, undefined, { pay: "https://site.example.com" })).toContain('const start = "https://site.example.com/api/public/clinic/cork-a/start";');
    expect(activationPage(cl, undefined)).toContain('const start = "/api/public/clinic/cork-a/start";');
    expect(activationPage(cl, undefined, { back: "unavailable" })).toContain("not available");
  });
  it("unset: pages post to their own address, as before", () => {
    expect(callScript("cork-a", "/calls", [], "Aoife")).toContain('const base = "/api/public/clinic/" + SLUG;');
  });
  it("with the clinic address set, a call page loads the voice library and its resampler from there, never a CDN", () => {
    process.env.CLINIC_CALL_ORIGIN = ORIGIN;
    const s = callScript("cork-a", "/calls", ["free_slots"], "Aoife");
    expect(s).toContain(`import("${ORIGIN}/clinics/lib/elevenlabs-client-${ELEVEN_CLIENT.version}.js")`);
    expect(s).toContain(`libsampleratePath: "${ORIGIN}/clinics/lib/libsamplerate-${LIBSAMPLERATE.version}.worklet.js"`);
    expect(s).not.toContain("jsdelivr");
    const two = twoSidedPage({ slug: "cork-a", clinic: "Cork A", receptionist: "Aoife", boss: { owner: "Ann", inbox: [], today: [], objectives: [] } } as any, {}, "a".repeat(24));
    expect(two).toContain(`import("${ORIGIN}/clinics/lib/${LIB_FILES.client}")`);
    expect(two).toContain(`libsampleratePath: "${ORIGIN}/clinics/lib/${LIB_FILES.worklet}"`);
    expect(two).toContain(`url(${ORIGIN}/fonts/inter-400.woff2)`);
    expect(two).not.toMatch(/jsdelivr|googleapis|gstatic/);
  });
  it("unset (the rollback), the page imports the library as before", () => {
    expect(voiceLib({})).toEqual({ client: `https://cdn.jsdelivr.net/npm/@elevenlabs/client@${ELEVEN_CLIENT.version}/+esm` });
    expect(callScript("cork-a", "/calls", [], "Aoife")).not.toContain("libsampleratePath");
  });
  it("every font address of a clinic page on the clinic address when set, unchanged when not", () => {
    const env = { CLINIC_CALL_ORIGIN: ORIGIN };
    const head = clinicFonts(brandHead("x", PAGE_CSS), env);
    expect(head).toContain(`href="${ORIGIN}/clinics/fonts/source-serif-4.woff2"`);
    expect(head).toContain(`url(${ORIGIN}/clinics/fonts/hanken-grotesk.woff2)`);
    expect(head).toContain(`url(${ORIGIN}/fonts/inter-600.woff2)`);
    expect(head).toContain(`href="${ORIGIN}/clinics/favicon-32.png"`);
    expect(head).not.toMatch(/(url\(|href=")\/(clinics\/)?fonts\//);
    expect(clinicFonts(PAGE_CSS, {})).toBe(PAGE_CSS);
    process.env.CLINIC_CALL_ORIGIN = ORIGIN;
    expect(brandHead("x")).toContain(`url(${ORIGIN}/clinics/fonts/source-serif-4.woff2)`);
  });
  it("the pins match the server's devDependencies the release builds from, and every brand font has its file", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
    expect(pkg.devDependencies[ELEVEN_CLIENT.pkg]).toBe(ELEVEN_CLIENT.version);
    expect(pkg.devDependencies[LIBSAMPLERATE.pkg]).toBe(LIBSAMPLERATE.version);
    const fonts = path.join(__dirname, "..", "..", "..", "..", "scripts", "epic_domains", "clinics", "fonts");
    for (const [, files] of Object.entries(GOOGLE_FONTS)) for (const [file] of files) expect(fs.statSync(path.join(fonts, file)).size).toBeGreaterThan(4000);
  });
  it("maps the public site's page shapes; the payment page stays on the main server", () => {
    const q = (s = "") => new URLSearchParams(s);
    const al = pageAliases({ CLINIC_PAGE_ALIASES: "demo=harbour-dental-demo, ours=our-clinic, Bad=x" });
    expect(al).toEqual({ demo: "harbour-dental-demo", ours: "our-clinic" });
    expect(directPath("/clinics/demo", q(), al)).toBe("/api/public/clinic/harbour-dental-demo");
    expect(directPath("/clinics/ours", q(), al)).toBe("/api/public/clinic/our-clinic");
    expect(directPath("/clinics/cork-a", q("k=abc123"))).toBe("/api/public/clinic/cork-a/trial");
    expect(directPath("/clinics/cork-a", q())).toBeUndefined();
    expect(directPath("/clinics/cork-a/llamada", q())).toBe("/api/public/clinic/cork-a/llamada");
    expect(directPath("/clinics/cork-a/demo", q("k=acf1faa1ad133270c09d3f36"))).toBe("/api/public/clinic/cork-a/demo");
    expect(directPath("/clinics/cork-a/demo", q("k=short"))).toBeUndefined();
    expect(directPath("/carta/K7M4QP", q())).toBe("/api/public/carta/K7M4QP");
    expect(directPath("/clinics/cork-a/activar", q())).toBeUndefined();
  });
});

describe("the clinic records server answers the clinic address", () => {
  process.env.CLINIC_PAGE_ORIGINS = SITE;
  process.env.CLINIC_HOME_URL = SITE;
  const dir = tmp();
  const site = path.join(dir, "site");
  fs.mkdirSync(path.join(site, "fonts"), { recursive: true });
  fs.writeFileSync(path.join(site, "fonts", "hanken-grotesk.woff2"), "font");
  fs.writeFileSync(path.join(site, "index.html"), "landing");
  fs.writeFileSync(path.join(dir, "secret.txt"), "no");
  const lib = path.join(dir, "clinic-lib");
  fs.mkdirSync(lib);
  fs.writeFileSync(path.join(lib, LIB_FILES.client), "export const Conversation = 1;");
  fs.writeFileSync(path.join(lib, LIB_FILES.worklet), "registerProcessor('x', class {});");
  let t = 1_000_000;
  const s = createClinicServer({ db: clinicDb(path.join(dir, "clinic.db")), clinicsDir: () => path.join(dir, "clinics"), key: async () => undefined, send: async () => ({ ok: true }) as any, staticSite: () => site, libDir: () => lib, now: () => t });
  const from = (ip: string, h: Record<string, string> = {}) => ({ headers: { "cf-connecting-ip": ip, ...h } });

  it("lets a page on the public site post across, and no other site", async () => {
    const pre = await s.public.request("/api/public/clinic/cork-a/calls", { method: "OPTIONS", headers: { origin: SITE, "access-control-request-method": "POST" } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-origin")).toBe(SITE);
    expect(pre.headers.get("access-control-allow-headers")).toBe("content-type");
    const bad = await s.public.request("/api/public/clinic/cork-a/calls", { method: "OPTIONS", headers: { origin: "https://evil.example" } });
    expect(bad.status).toBe(403);
    const r = await s.public.request("/api/health", from("9.9.9.1", { origin: SITE }));
    expect(r.headers.get("access-control-allow-origin")).toBe(SITE);
    expect(r.headers.get("x-clinic-host")).toBe("epic-clinic-de");
    const r2 = await s.public.request("/api/health", from("9.9.9.1", { origin: "https://evil.example" }));
    expect(r2.headers.get("access-control-allow-origin")).toBeNull();
  });
  it("still answers nothing but the clinic shapes: no staff view, no checkout, no payment page", async () => {
    expect((await s.public.request("/api/clinic-demo/calls", from("9.9.9.2"))).status).toBe(404);
    expect((await s.public.request("/api/public/clinic/cork-a/checkout", { method: "POST", ...from("9.9.9.2") })).status).toBe(404);
    expect((await s.public.request("/clinics/cork-a/activar", from("9.9.9.2"))).status).toBe(404);
    expect((await s.public.request("/api/inbox", from("9.9.9.2"))).status).toBe(404);
  });
  it("serves the clinic site's fonts, never another file; the landing page stays on the public site", async () => {
    const f = await s.public.request("/clinics/fonts/hanken-grotesk.woff2", from("9.9.9.3"));
    expect(f.status).toBe(200);
    expect(f.headers.get("content-type")).toBe("font/woff2");
    expect((await s.public.request("/clinics/index.html", from("9.9.9.3"))).status).toBe(404);
    expect((await s.public.request("/clinics/../secret.txt", from("9.9.9.3"))).status).toBe(404);
    const l = await s.public.request("/clinics/", from("9.9.9.3"));
    expect(l.status).toBe(302);
    expect(l.headers.get("location")).toBe(`${SITE}/clinics/`);
  });
  it("serves the release's voice library to a page on either address, and no other file there", async () => {
    const r = await s.public.request(`/clinics/lib/${LIB_FILES.client}`, from("9.9.9.8", { origin: SITE }));
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    // public files: any page may read them, so a copy the edge cached for one page works for the other
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    expect(await r.text()).toContain("Conversation");
    expect((await s.public.request(`/clinics/lib/${LIB_FILES.worklet}`, from("9.9.9.8"))).status).toBe(200);
    expect((await s.public.request("/clinics/lib/elevenlabs-client-9.9.9.js", from("9.9.9.8"))).status).toBe(404);
    expect((await s.public.request("/clinics/lib/other.js", from("9.9.9.8"))).status).toBe(404);
    expect((await s.public.request("/clinics/lib/..%2Fsecret.txt", from("9.9.9.8"))).status).toBe(404);
  });
  it("a page's own files do not count against the visitor's 30 a minute", async () => {
    for (let i = 0; i < 40; i++) expect((await s.public.request(`/clinics/lib/${LIB_FILES.client}`, from("9.9.9.9"))).status).toBe(200);
    expect((await s.public.request("/api/health", from("9.9.9.9"))).status).toBe(200);
  });
  it("an old trial link keeps working", async () => {
    const r = await s.public.request("/clinics/cork-a/trial?k=abc", from("9.9.9.4"));
    expect(r.status).toBe(301);
    expect(r.headers.get("location")).toBe("/clinics/cork-a?k=abc");
  });
  it("keeps the proxy's guards: 30 requests a minute a visitor, a body of at most 256 KB", async () => {
    for (let i = 0; i < 30; i++) expect((await s.public.request("/api/health", from("9.9.9.5"))).status).toBe(200);
    expect((await s.public.request("/api/health", from("9.9.9.5"))).status).toBe(429);
    expect((await s.public.request("/api/health", from("9.9.9.6"))).status).toBe(200);
    t += 61_000;
    expect((await s.public.request("/api/health", from("9.9.9.5"))).status).toBe(200);
    const big = await s.public.request("/api/public/clinic/cork-a/calls", { method: "POST", headers: { "cf-connecting-ip": "9.9.9.7", "content-type": "application/json", "content-length": "300000" }, body: "{}" });
    expect(big.status).toBe(413);
  });
});
