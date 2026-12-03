import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { clinicPrompt, isDental, loadClinics } from "../src/clinicDemo.js";

// A workspace that is not a dental practice offers its own services, read from its own file, never a dental list;
// a dental practice keeps its prompt as it was.
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "clinics-own-"));
const hours = { lunes: ["09:00-14:00"], martes: ["09:00-14:00"] };
const price = "Sam gives the price once he knows the project";
fs.writeFileSync(
  path.join(DIR, "northwind-lab.json"),
  JSON.stringify({
    slug: "northwind-lab", clinic: "Northwind", city: "Host1", lang: "en", kind: "a software and AI lab", receptionist: "Clara", hours,
    services: [
      { name: "AI products: language models built into the product", price },
      { name: "Data science: simple automated analytics", price },
      { name: "Intro meeting", price, minutes: 30 },
      { name: "Project meeting", price, minutes: 60 },
    ],
    dentists: ["Sam"],
  }),
);
fs.writeFileSync(
  path.join(DIR, "harbour-dental.json"),
  JSON.stringify({ slug: "harbour-dental", clinic: "Harbour Dental", city: "Host1", lang: "en", kind: "a dental practice", hours, services: [{ name: "Check-up", price: "65 euro", minutes: 30 }], dentists: ["Dr. Sam"] }),
);
const clinics = loadClinics(DIR);

describe("a non-dental workspace offers its own services", () => {
  const lab = clinics.get("northwind-lab")!;
  const p = clinicPrompt(lab);

  it("tells a lab from a dental practice", () => {
    expect(isDental(lab)).toBe(false);
    expect(isDental(clinics.get("harbour-dental")!)).toBe(true);
    expect(isDental({ kind: undefined })).toBe(true);
  });

  it("lists its own services, books its meetings and says what it offers", () => {
    expect(p).toContain("What Northwind offers, and prices");
    for (const s of lab.services) expect(p).toContain(s.name);
    expect(p).toContain("you book by the kind of visit only (Intro meeting or Project meeting)");
    expect(p).toContain("When asked what Northwind does or offers");
    expect(p).toContain("offer an Intro meeting.");
    expect(p).toContain("Team: Sam.");
  });

  it("carries no dental visit types", () => {
    expect(p).not.toMatch(/a check-up, a cleaning|offer a check-up|Treatments and prices|Dentists:|swollen jaw|dentist or doctor|emergency slot/);
  });

  it("a dental practice keeps its dental visit kinds", () => {
    const q = clinicPrompt(clinics.get("harbour-dental")!);
    expect(q).toContain("(a check-up, a cleaning, a treatment or an emergency appointment)");
    expect(q).toContain("Treatments and prices:");
    expect(q).toContain("offer a check-up.");
    expect(q).toContain("Dentists: Dr. Sam.");
  });
});
