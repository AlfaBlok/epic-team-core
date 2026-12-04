import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { clinicOfWorkspace, clinicsOfWorkspace, mountClinicWorkspace } from "../src/clinicWorkspace.js";
import { clinicIn, type Clinic } from "../src/clinicDemo.js";
import { isTenantSafe } from "../src/auth/routeScope.js";

// The owner's words (4 Dec 2026): "One account of EpicDesk, and then inside I have 10 wheels ... each wheel is
// like an environment with different knowledge, a different number, and a different ElevenLabs agent". A clinic file's
// `wheelOf` shows it as a wheel of another workspace; its own workspace keeps it too.

const WS = "et-studio-1";
const base = { city: "Barcelona", lang: "en", receptionist: "Clara", memory: "calls", hours: { lunes: ["09:00-18:00"] }, services: [{ name: "Intro call", price: "free" }] };
const mk = (o: Record<string, unknown>) => clinicIn.parse({ ...base, ...o }) as Clinic;
const clinics = new Map<string, Clinic>([
  ["studio", mk({ slug: "studio", clinic: "Studio", workspace: WS })],
  ["bakery", mk({ slug: "bakery", clinic: "Bakery", workspace: "et-bakery-1", wheelOf: [WS] })],
  ["garage", mk({ slug: "garage", clinic: "Garage", receptionist: "Leo", workspace: "et-garage-1", wheelOf: [WS] })],
  ["other", mk({ slug: "other", clinic: "Other", workspace: "et-other-1" })],
]);

const rig = () => {
  const api = new Hono();
  const decided: { id: string; slug?: string }[] = [];
  mountClinicWorkspace(api, {
    clinics: () => clinics,
    tabs: () => [{ id: "agent", label: "Agent" }],
    chaptersHere: (slug) => `<p>chapters of ${slug}</p>`,
    callLinkHere: (c) => `/api/public/clinic/${c.slug}`,
    decideHere: async (id, b) => {
      decided.push({ id, slug: b.slug });
      return { ok: true };
    },
  });
  const app = new Hono();
  app.route("/api", api);
  return { app, decided };
};

describe("one account, several wheels", () => {
  it("lists the workspace's own clinic first, then every wheel that names it", () => {
    expect(clinicsOfWorkspace(clinics, WS).map((c) => c.slug)).toEqual(["studio", "bakery", "garage"]);
    expect(clinicOfWorkspace(clinics, WS)?.slug).toBe("studio");
    expect(clinicOfWorkspace(clinics, WS, "garage")?.slug).toBe("garage");
    expect(clinicOfWorkspace(clinics, WS, "other")).toBeUndefined();
    // the wheel keeps its own workspace
    expect(clinicOfWorkspace(clinics, "et-bakery-1")?.slug).toBe("bakery");
    expect(clinicsOfWorkspace(clinics, "et-other-1").map((c) => c.slug)).toEqual(["other"]);
  });

  it("GET /clinic names the wheels and opens the one asked for on its own chapters", async () => {
    const { app } = rig();
    const one = (await (await app.request(`/api/tenants/${WS}/clinic`)).json()) as Record<string, any>;
    expect(one.slug).toBe("studio");
    expect(one.chapters).toBe(`/api/tenants/${WS}/clinic/chapters`);
    expect(one.wheels.map((w: { clinic: string }) => w.clinic)).toEqual(["Studio", "Bakery", "Garage"]);
    const leads = (await (await app.request(`/api/tenants/${WS}/clinic?wheel=garage`)).json()) as Record<string, any>;
    expect(leads.slug).toBe("garage");
    expect(leads.receptionist).toBe("Leo");
    expect(leads.chapters).toBe(`/api/tenants/${WS}/clinic/w/garage/chapters`);
    expect(leads.callLink).toBe("/api/public/clinic/garage");
    // a workspace with one clinic shows no wheel picker
    const other = (await (await app.request(`/api/tenants/et-other-1/clinic`)).json()) as Record<string, any>;
    expect(other.wheels).toBeUndefined();
  });

  it("each wheel's chapters and decisions go to that wheel only", async () => {
    const { app, decided } = rig();
    expect(await (await app.request(`/api/tenants/${WS}/clinic/w/bakery/chapters`)).text()).toContain("chapters of bakery");
    expect(await (await app.request(`/api/tenants/${WS}/clinic/chapters`)).text()).toContain("chapters of studio");
    expect((await app.request(`/api/tenants/${WS}/clinic/w/other/chapters`)).status).toBe(404);
    const r = await app.request(`/api/tenants/${WS}/clinic/w/garage/learnings/lp_1`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "action=approve" });
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe(`/api/tenants/${WS}/clinic/w/garage/chapters#inbox`);
    expect(decided).toEqual([{ id: "lp_1", slug: "garage" }]);
  });

  it("a customer workspace may open each wheel's chapters and press its inbox", () => {
    expect(isTenantSafe("GET", `/api/tenants/${WS}/clinic/w/garage/chapters`)).toBe(true);
    expect(isTenantSafe("POST", `/api/tenants/${WS}/clinic/w/garage/learnings/lp_0123456789abcdef`)).toBe(true);
    expect(isTenantSafe("POST", `/api/tenants/${WS}/clinic/w/garage/feedback/cc_0123456789abcdef01234567`)).toBe(true);
    expect(isTenantSafe("POST", `/api/tenants/${WS}/clinic/w/garage/chapters`)).toBe(false);
  });
});
