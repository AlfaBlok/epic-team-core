import { afterEach, describe, expect, it } from "vitest";
import { askGateProblem, isProviderPage, keyLinkProblem, NO_KEY_PAGE } from "../src/inbox/askGate.js";
import { parseAsks } from "../src/inbox/asks.js";
import { resetSites, setSites } from "../src/identity.js";

// E948-S260: his yes on E948-S256's card, "Should a key box ask also link where you get the key?" "Yes: go ahead".
const ask = (rest: string, state = "open") => {
  const a = parseAsks(`## Waiting on\n\n- [ask E948-A1: provide @Sam since 2026-12-06${state === "open" ? "" : ` ${state}`}] ${rest}`)[0];
  expect(a).toBeDefined();
  return a!;
};
const WHY = "why Sam: only the account owner can make the key — about: the Stripe key";

describe("E948-S260 a key box links where he gets the key", () => {
  afterEach(() => resetSites());

  it("passes a key ask that links the provider's own key page", () => {
    expect(askGateProblem(ask(`The Stripe key from https://dashboard.stripe.com/apikeys — ${WHY} — secret: memo STRIPE_SECRET_KEY`))).toBeUndefined();
    expect(askGateProblem(ask(`[ads.google.com API Center](https://ads.google.com/aw/apicenter) : You give: one developer token — ${WHY} — secret: ads GOOGLE_ADS_DEVELOPER_TOKEN`))).toBeUndefined();
  });

  it("holds a key ask that links only our own steps page, and tells its owner why", () => {
    setSites({ teamUrl: "https://cloud.team.example.com" });
    const a = ask(`[The desk on its own Stripe account](https://cloud.team.example.com/steps/view/sp_1/?focus=access#access) : You give: a new live key — ${WHY} — secret: console DESK_STRIPE_LIVE_KEY`);
    const p = askGateProblem(a);
    expect(p).toMatch(new RegExp(`^${NO_KEY_PAGE}: its key box for DESK_STRIPE_LIVE_KEY does not link where Sam gets the key`));
    expect(p).toMatch(/dashboard\.stripe\.com\/apikeys/);
  });

  it("holds a key ask with no link at all by this rule, the more precise reason", () => {
    expect(keyLinkProblem(ask(`The Stripe key — ${WHY} — secret: memo STRIPE_SECRET_KEY`))).toMatch(new RegExp(`^${NO_KEY_PAGE}`));
  });

  it("leaves asks without a key box, and answered key asks, alone", () => {
    expect(keyLinkProblem(ask(`Open https://team.example.com/x — ${WHY}`))).toBeUndefined();
    expect(keyLinkProblem({ ...ask(`The Stripe key — ${WHY} — secret: memo STRIPE_SECRET_KEY`), state: "answered" })).toBeUndefined();
  });

  it("counts only a site that is not ours as the provider's page", () => {
    setSites({ teamUrl: "https://cloud.team.example.com", socialUrl: "https://cloud.social.example.com", customerHosts: "clinic.example.org=clinic" });
    expect(isProviderPage("https://dashboard.stripe.com/apikeys")).toBe(true);
    expect(isProviderPage("platform.openai.com/api-keys")).toBe(true);
    expect(isProviderPage("https://cloud.team.example.com/steps/view/sp_1")).toBe(false);
    expect(isProviderPage("https://team.example.com/keys")).toBe(false);
    expect(isProviderPage("https://cloud.social.example.com/inbox")).toBe(false);
    expect(isProviderPage("https://clinic.example.org/settings")).toBe(false);
    expect(isProviderPage("http://host1.tail-example.ts.net:19256/")).toBe(false);
    expect(isProviderPage("https://github.com/Acme/team/blob/main/docs/spines/root.md")).toBe(false);
    expect(isProviderPage("http://10.0.0.4/keys")).toBe(false);
  });
});
