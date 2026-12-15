import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ownerName } from "../identity.js";

/**
 * A call changes his objectives. His chat note vn_2ecbe5b4, 29 Nov 12:07Z: "If I cannot have a
 * conversation and it be turned into objectives, we may as well shut down the product." His note e-b2cd17, 13:49Z: "You need
 * to be able to reliably change the objectives ... This is what the project is about."
 *
 *   he says it ──▶ propose_objective_change ──▶ console: objective_change.py plan (checks it, nothing written)
 *                                                   │ the read-back, one sentence
 *   "yes" ◀────── the voice reads it back ◀─────────┘
 *     │
 *     └──▶ confirm_objective_change ──▶ objective_change.py apply: docs/pursuits.json and the scorecards (the workspace
 *                                        data repo), the week's freeze, the change log with his words, one commit
 *                                        ──▶ the console's objectives re-read now: his sidebar and objectives page show it
 *
 * The objective manager changes its own objective (the call passes its id as scope); the Team desk manager changes
 * anything across objectives (moving a key result, parking or bringing back an objective). Nothing is invented: the new
 * words must be his, the writer refuses words he did not say, and nothing is written without his yes to the read-back.
 */

// add_objective: the one way a new objective is made, the same writer the desk's card and the miner call
// move_objective: an objective up or down his order, `to` its new place ("1", "above <objective>"); the next call opens on it
export const CHANGE_KINDS = ["add_objective", "rename_objective", "rename_key_result", "add_key_result", "remove_key_result", "set_target", "move_key_result", "park_objective", "unpark_objective", "move_objective"] as const;
export const CHANGE_TOOL_NAMES = ["propose_objective_change", "confirm_objective_change"] as const;
export const isChangeTool = (name: string) => (CHANGE_TOOL_NAMES as readonly string[]).includes(name);

export const CHANGE_TOOLS = [
  {
    type: "function",
    name: "propose_objective_change",
    description: `When ${ownerName()} asks to change one of his objectives or key results, call this first with his words. kind is one of: ${CHANGE_KINDS.join(", ")}. It checks the change and answers with one sentence to read back to him; nothing is written yet. Never invent: "to" and "target" use only his own words.`,
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", description: `One of: ${CHANGE_KINDS.join(", ")}.` },
        objective: { type: "string", description: "The objective it is about, by its name as he says it (add_objective: its product, like EpicTeam)." },
        key_result: { type: "string", description: "The key result it is about, in his words (not for rename_objective, add_key_result, park or unpark)." },
        to: { type: "string", description: "The new name (add_objective: the new objective's name, Product: goal), the new key result's words, the new target, for move_key_result the objective it goes to, or for move_objective its new place in his order (a number like 1, or above or below another objective). His words only." },
        key_results: { type: "array", items: { type: "string" }, description: "add_objective only: its key results, each one sentence in his words (one at least)." },
        target: { type: "string", description: "add_key_result only: its target when he said one." },
        words: { type: "string", description: "His exact words asking for it, as he said them, never your summary." },
      },
      required: ["kind", "objective", "words"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "confirm_objective_change",
    description: `After you read the change back and ${ownerName()} said yes, call this with the change id and his yes. It writes the change to his objectives, logs it with his words, and it shows on his objectives page within a minute.`,
    parameters: {
      type: "object",
      properties: {
        change_id: { type: "string", description: "The change id propose_objective_change gave." },
        yes_words: { type: "string", description: "His words saying yes, as he said them." },
      },
      required: ["change_id", "yes_words"],
      additionalProperties: false,
    },
  },
];

/** the rule a call that can change his objectives adds to its instructions. */
export function changeRule(scope: { objective?: string } = {}): string {
  const who = scope.objective
    ? `You can change this objective, ${scope.objective}, and its key results: rename it or a key result, add or remove a key result, change a target. Moving a key result to another objective and parking or bringing back an objective are the Team desk manager's: offer to switch him to it.`
    : "You can change any of his objectives and key results: add a new objective with its key results, rename, add or remove a key result, change a target, move a key result to another objective, park or bring back an objective, and move an objective up or down his order (move_objective: the next call opens on his new number one).";
  return [
    `Changing his objectives on this call: ${who}`,
    `When he asks for a change, call propose_objective_change with his exact words. Then read its read-back to him, that one sentence, and wait. Only when he says yes, call confirm_objective_change with the change id and his yes words, then tell him in one line it is written and shows on his objectives page within a minute. If he says no or changes it, propose again with his new words. If it is refused, say the reason in one line and ask him. Never say it is changed before confirm_objective_change answers that it is written. Never pass a change of his objectives to the desk as a note: write it here.`,
  ].join("\n");
}

type Pending = { id: string; callId: string; change: Record<string, unknown>; readBack: string; at: number };
export type ChangeRunner = (cmd: "plan" | "apply", change: Record<string, unknown>) => Promise<{ ok: boolean; reason?: string; readBack?: string; commit?: string; id?: string; [k: string]: unknown }>;

/** run scripts/objective_change.py of the home checkout with the change on stdin; its one JSON line back. */
export function scriptRunner(home: () => string | undefined, python = "python3"): ChangeRunner {
  return (cmd, change) =>
    new Promise((ok) => {
      const dir = home();
      const script = dir ? path.join(dir, "scripts", "objective_change.py") : "";
      if (!dir || !fs.existsSync(script)) return ok({ ok: false, reason: "the objectives writer is not on this console" });
      const child = execFile(python, [script, cmd], { cwd: dir, timeout: 90_000, maxBuffer: 1 << 20 }, (err, out, errOut) => {
        const line = String(out ?? "").trim().split("\n").pop() ?? "";
        try {
          return ok(JSON.parse(line));
        } catch {
          return ok({ ok: false, reason: `the writer failed: ${String(errOut || err?.message || line).trim().slice(-200)}` });
        }
      });
      child.stdin?.end(JSON.stringify(change));
    });
}

/**
 * the two tools on one console: propose keeps the checked change on the call until his yes; confirm writes it.
 * `scope` is the objective id an objective manager's call may change (the Team desk manager's call passes none).
 */
export function createObjectiveChanges(o: { run: ChangeRunner; wrote?: () => void; now?: () => number }) {
  const now = o.now ?? Date.now;
  const pending = new Map<string, Pending>();
  let n = 0;
  const TTL = 15 * 60_000;
  const str = (v: unknown, max = 600) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  return {
    async handle(callId: string, tool: string, args: Record<string, unknown>, ctx: { scope?: string; by: string }): Promise<string> {
      for (const [k, p] of pending) if (now() - p.at > TTL) pending.delete(k);
      if (tool === "propose_objective_change") {
        const change: Record<string, unknown> = {
          kind: str(args.kind, 40),
          objective: str(args.objective, 300) || ctx.scope || "",
          keyResult: str(args.key_result, 300),
          to: str(args.to, 300),
          target: str(args.target, 120),
          ...(Array.isArray(args.key_results) ? { keyResults: args.key_results.slice(0, 8).map((k) => str(k, 300)).filter(Boolean) } : {}),
          words: str(args.words, 2000),
          // his own lines on this call so far (the call's screen sends them): a word he said on this call is his
          heard: str(args.heard, 6000),
          callId,
          by: ctx.by,
          ...(ctx.scope ? { scope: ctx.scope } : {}),
        };
        const r = await o.run("plan", change);
        if (!r.ok) {
          console.log(`[voice] ${callId} objective change refused: ${r.reason ?? "refused"}`);
          return `Not possible as said: ${r.reason ?? "refused"}. Do not pass it to the desk. Ask him now to say the key result or name in his own words, then call propose_objective_change again with exactly those words as "to" and "words".`;
        }
        const id = `ch${++n}-${callId.slice(-4)}`;
        pending.set(id, { id, callId, change, readBack: String(r.readBack ?? ""), at: now() });
        console.log(`[voice] ${callId} objective change ${id} proposed: ${r.readBack}`);
        return `Change id ${id}. Read this back to him now, word for word, and wait for his yes: "${r.readBack}" Only after his yes call confirm_objective_change with change_id ${id} and his yes words.`;
      }
      if (tool === "confirm_objective_change") {
        const p = pending.get(str(args.change_id, 40));
        if (!p || p.callId !== callId) return "No change waits with that id on this call. Propose it again with his words, read it back, and wait for his yes.";
        const r = await o.run("apply", { ...p.change, yes: str(args.yes_words, 300) });
        if (!r.ok) {
          console.log(`[voice] ${callId} objective change ${p.id} not written: ${r.reason ?? "refused"}`);
          return `Not written: ${r.reason ?? "refused"}. Tell him in one line.`;
        }
        pending.delete(p.id);
        o.wrote?.();
        console.log(`[voice] ${callId} objective change ${p.id} written: ${r.id} commit ${r.commit || "(not pushed)"}`);
        return `Written${r.commit ? ` (commit ${r.commit})` : ""}. Tell him in one line it is done and shows on his objectives page within a minute.`;
      }
      return "No such tool on this call.";
    },
    /** what waits for his yes on a call (tests and the page). */
    pendingOf: (callId: string) => [...pending.values()].filter((p) => p.callId === callId).map((p) => ({ id: p.id, readBack: p.readBack })),
  };
}

/** who a change is written as: the objective manager scoped to its own objective, the Team desk manager unscoped. */
export type ChangeAs = { scope?: string; by: string };

/**
 * who holds a call's line after switch_to. An objective manager hands a move to the Team desk manager on the
 * same call; from then on the change tools carry the Team desk manager's powers, never the line's first scope (and a
 * desk call passed to an objective manager is scoped to that objective). `back` to the line's own clears it.
 */
export function createLineHolders() {
  const held = new Map<string, ChangeAs>();
  return {
    set: (callId: string, as: ChangeAs) => void held.set(callId, as),
    clear: (callId: string) => void held.delete(callId),
    as: (callId: string, own: ChangeAs): ChangeAs => held.get(callId) ?? own,
  };
}

/**
 * the social product's New objective screen makes an objective through the same writer as the call, the desk's card and
 * the miner's yes (scripts/objective_change.py add_objective), so it lands in his one list in the same shape as every other.
 * Before, the screen made a campaign in place of an objective; a campaign is now something the objective has, added after.
 *
 *   he types a name and its key results ──▶ preview: objective_change.py plan (nothing written) ──▶ the read-back sentence
 *   he presses Create objective ──────────▶ create:  objective_change.py apply, his press as his yes ──▶ his list re-read
 *
 * What he types on his own screen is his words; his press on Create, after the read-back, is his yes.
 */
export type ScreenObjectiveInput = { name?: unknown; keyResults?: unknown; greenWhen?: unknown; product?: unknown };
export const SCREEN_YES = "Yes, create it";

/** the change the screen's typed objective makes; an error string when a part is missing. */
export function screenChange(input: ScreenObjectiveInput, o: { owner: string; product: string; at: string }): Record<string, unknown> | string {
  const str = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
  const product = str(input.product, 60) || o.product;
  let name = str(input.name, 200);
  if (!name) return "the new objective's name is missing";
  if (!name.includes(":")) name = `${product}: ${name}`;
  const raw = Array.isArray(input.keyResults) ? input.keyResults : typeof input.keyResults === "string" ? input.keyResults.split("\n") : [];
  const keyResults = raw.map((k) => str(k, 300).replace(/^[-*•]\s*/, "")).filter(Boolean).slice(0, 8);
  if (!keyResults.length) return "every objective has at least one key result: say how you will know it is done";
  const greenWhen = str(input.greenWhen, 400);
  const words = `${name}. Key results: ${keyResults.join("; ")}.${greenWhen ? ` Green when: ${greenWhen}.` : ""}`;
  return {
    kind: "add_objective",
    objective: name.split(":", 1)[0].trim(),
    to: name,
    keyResults,
    ...(greenWhen ? { greenWhen } : {}),
    words,
    callId: `screen-${o.at.replace(/[^0-9]/g, "").slice(0, 14)}`,
    by: `${o.owner} on the ${product} New objective screen`,
  };
}

/** preview and create for the screen, on the one writer (`run`); `wrote` re-reads his objectives after a write. */
export function screenObjectives(o: { run: ChangeRunner; wrote?: () => void; owner: () => string; product: () => string; now?: () => Date }) {
  const change = (input: ScreenObjectiveInput) => screenChange(input, { owner: o.owner(), product: o.product(), at: (o.now?.() ?? new Date()).toISOString() });
  return {
    async preview(input: ScreenObjectiveInput) {
      const ch = change(input);
      if (typeof ch === "string") return { ok: false as const, reason: ch };
      const r = await o.run("plan", ch);
      return r.ok ? { ok: true as const, readBack: String(r.readBack ?? ""), objective: String(r.objective ?? ""), objectiveName: String(r.objectiveName ?? ch.to) } : { ok: false as const, reason: r.reason ?? "refused" };
    },
    async create(input: ScreenObjectiveInput) {
      const ch = change(input);
      if (typeof ch === "string") return { ok: false as const, reason: ch };
      const r = await o.run("apply", { ...ch, yes: SCREEN_YES });
      if (!r.ok) return { ok: false as const, reason: r.reason ?? "refused" };
      o.wrote?.();
      return { ok: true as const, id: String(r.id ?? ""), objective: String(r.objective ?? ""), objectiveName: String(r.objectiveName ?? ch.to), commit: String(r.commit ?? "") };
    },
  };
}
