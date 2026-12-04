// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ClinicReceptionistTab, type WorkspaceClinic } from "./clinicReceptionist";

// the owner's words ("let's make this demo live in the customer environment"): the receptionist inside the workspace.
const harbour: WorkspaceClinic = {
  tenant: "et-harbour-1",
  slug: "harbour-dental-demo",
  clinic: "Harbour Dental",
  city: "Cork",
  receptionist: "Aoife",
  lang: "en",
  madeUp: true,
  tabs: [
    { id: "agent", label: "Agent" },
    { id: "customers", label: "Customers" },
    { id: "calls", label: "Calls" },
    { id: "training", label: "Training" },
  ],
  callLink: "https://epicteam.app/clinics/harbour-dental-demo/demo?k=abc",
  chapters: "/api/tenants/et-harbour-1/clinic/chapters",
};

describe("the receptionist inside its workspace", () => {
  afterEach(cleanup);
  it("leads with who answers, offers the call, and shows the clinic's inbox then each chapter of its product file", () => {
    render(<ClinicReceptionistTab clinic={harbour} />);
    expect(screen.getByTestId("clinic-answer").textContent).toBe("Aoife answers Harbour Dental's calls. Every call lands here.");
    expect(screen.getByTestId("clinic-call").getAttribute("href")).toBe(harbour.callLink);
    expect([...screen.getByTestId("clinic-chapters").querySelectorAll("[data-testid^=clinic-chapter-]")].map((b) => b.textContent)).toEqual(["Inbox", "Agent", "Customers", "Calls", "Training"]);
    expect(screen.getByTestId("clinic-frame").getAttribute("src")).toBe("/api/tenants/et-harbour-1/clinic/chapters");
    fireEvent.click(screen.getByTestId("clinic-chapter-customers"));
    expect(screen.getByTestId("clinic-chapter-customers").className).toContain("bg-foreground");
    expect(screen.getByTestId("clinic-frame").getAttribute("src")).toBe("/api/tenants/et-harbour-1/clinic/chapters");
  });

  it("a workspace running several businesses shows each as a wheel first, its own one open", () => {
    const wheels = [
      { slug: "harbour-dental-demo", clinic: "Harbour Dental", receptionist: "Aoife" },
      { slug: "bakery", clinic: "Bakery", receptionist: "Clara" },
      { slug: "garage", clinic: "Garage", receptionist: "Clara" },
    ];
    render(<ClinicReceptionistTab clinic={{ ...harbour, wheels }} />);
    expect([...screen.getByTestId("clinic-wheels").querySelectorAll("button")].map((b) => b.querySelector("span")?.textContent)).toEqual(["Harbour Dental", "Bakery", "Garage"]);
    expect(screen.getByTestId("clinic-wheel-harbour-dental-demo").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("clinic-frame").getAttribute("src")).toBe("/api/tenants/et-harbour-1/clinic/chapters");
  });
});
