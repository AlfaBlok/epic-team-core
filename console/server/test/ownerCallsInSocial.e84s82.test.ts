import { describe, expect, it } from "vitest";
import { isOwnerLoginEmail } from "../src/auth/oauth.js";
import { TENANT_SAFE } from "../src/auth/routeScope.js";

// 28 Nov (vn_cc825282, 28 Nov 15:43Z): "If I'm in Epic Social, I'm in Epic Social. If I call the Epic Social
// guy, I call him from Epic Social." His Google signs in to his the social product workspace as itself, so the owner's calls
// (Team desk partner, the social product partner, objectives) must count that email as his, and the Team desk partner's routes
// must pass the world gate there.
describe("the owner's calls run inside the social product", () => {
  const env = { CONSOLE_CUSTOMER_LOGINS: "google|owner@example.com|team|owner+team@example.com google|owner@example.org|social|owner+social@example.com" } as NodeJS.ProcessEnv;
  it("his Google provider email and his mapped logins are his; nobody else's is", () => {
    expect(isOwnerLoginEmail("Owner@example.com", env)).toBe(true);
    expect(isOwnerLoginEmail("owner+team@example.com", env)).toBe(true);
    expect(isOwnerLoginEmail("owner+social@example.com", env)).toBe(true);
    expect(isOwnerLoginEmail("stranger@example.com", env)).toBe(false);
    expect(isOwnerLoginEmail("", env)).toBe(false);
  });
  it("the Team desk partner's call routes pass the world gate (no 403 world_scope on the social product)", () => {
    const ok = (m: string, p: string) => TENANT_SAFE.some(([ms, re]) => ms.split("|").includes(m) && re.test(p));
    expect(ok("GET", "/api/voice/coach/state")).toBe(true);
    expect(ok("POST", "/api/voice/coach/calls")).toBe(true);
    expect(ok("POST", "/api/voice/coach/calls/warm")).toBe(true);
    expect(ok("POST", "/api/voice/coach/calls/call_1/relay")).toBe(true);
    expect(ok("POST", "/api/voice/coach/calls/call_1/tool")).toBe(true);
    expect(ok("GET", "/api/voice/coach/calls/call_1/status")).toBe(true);
    expect(ok("PUT", "/api/voice/coach/settings")).toBe(false);
  });
});
