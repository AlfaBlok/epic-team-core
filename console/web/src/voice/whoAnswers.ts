/**
 * Who answers each Call (the owner, 29 Nov, vn_812a5e3d: "I have the team desk manager, and I have the objective manager.
 * These are the two types of people I can call. It's always the same ... in each of them [the two apps] ... the campaign
 * manager or the objective manager. This is the same guy because an objective and a campaign is the same thing"; root L-102).
 * Exactly two people in each app, one name each, the same on the button, on the call screen and in the voice's greeting:
 *
 *   global inbox · Call   ─┐
 *   Team desk chat · Call ─┴──▶ Team desk manager  (all his objectives, passes his words to the desk)   /api/voice/coach
 *   an objective's page · Call ─┐
 *   a campaign's page · Call   ─┴──▶ <objective> manager (that objective only; a campaign is one)  /api/objectives/:id/voice
 *                                                                                                    /api/milestones/:id/voice
 * Every start button carries `data-call-to` (callKind below); scripts/sidebar_edge_check.mjs --calls fails on a third kind
 * or a second button on one screen, in both apps.
 */
/**
 * `shown` is what the call bar says (the owner: the full objective or campaign name, never cut
 * short): "manager of Acme: Launch Acme"; `name` stays the short role the voice greets by.
 */
export type WhoAnswers = { base: string; name: string; callee: string; shown: string };

/** the words after an objective's product ("Acme: Get 5 testers" → "Get 5 testers"). */
export const shortName = (s: string) => s.replace(/\s+/g, " ").trim().replace(/^[^:]{1,30}:\s*/, "").slice(0, 80) || s;

/** the whole name, spaces folded, never clipped ("Acme: Launch Acme"). */
export const fullName = (s: string) => s.replace(/\s+/g, " ").trim();

const who = (base: string, name: string, shown = name): WhoAnswers => ({ base, name, callee: `the ${name}`, shown });

export const TEAM_DESK_MANAGER = "Team desk manager";

export const whoAnswers = {
  /** the Team desk manager, the same person in both apps (the desk of a customer workspace keeps its own desk route). */
  teamDesk: (base = "/api/voice/coach") => who(base, TEAM_DESK_MANAGER),
  objective: (id: string, name: string) => who(`/api/objectives/${encodeURIComponent(id)}/voice`, `${shortName(name)} manager`, `manager of ${fullName(name) || id}`),
  campaign: (id: string, title: string) => who(`/api/milestones/${encodeURIComponent(id)}/voice`, `${shortName(title)} manager`, `manager of ${fullName(title) || id}`),
};

/** the two people anyone can call, by a call's routes: "desk" (the Team desk manager) or "objective" (an objective's manager). */
export type CallKind = "desk" | "objective" | "other";
export function callKind(base: string | undefined): CallKind {
  const b = base ?? "/api/voice";
  if (/^\/api\/(objectives|milestones)\/[^/]+\/voice$/.test(b)) return "objective";
  if (b === "/api/voice" || b === "/api/voice/coach" || /^\/api\/tenants\/[^/]+\/desk\/voice$/.test(b)) return "desk";
  return "other";
}
