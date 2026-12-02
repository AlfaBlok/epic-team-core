import fs from "node:fs";
import path from "node:path";

/**
 * Each product's share of the shared engine. The owner's call call_edd801b7, 29 Nov (Log/2026-11-29.md#^e-5b1cad):
 * "And how many are using like 80% of the kernel? ... this is another kind of piece of like a URL that I want to visit, and
 * I want it to give me a clear answer." The reading is computed from the code and config by scripts/engine_checks.py
 * (`share --write`, four times a day in pursuit_checks_commit.sh) into docs/engine/share.json in the home checkout; this
 * only reads it, never a number typed here.
 */
export const ENGINE_SHARE_FILE = "docs/engine/share.json";

export type EngineSharePart = { id: string; name: string; on: boolean; why: string };
export type EngineShareProduct = { id: string; name: string; on: number; of: number; share: number; parts: EngineSharePart[]; outside: string[]; repos: string[] };
export type EngineShare = { answer: string; n: number; of: number; target: number; rule: string; tests: Record<string, string>; measuredAt: string; products: EngineShareProduct[] };

export function readEngineShare(dir: string | undefined): EngineShare | undefined {
  if (!dir) return undefined;
  try {
    const v = JSON.parse(fs.readFileSync(path.join(dir, ENGINE_SHARE_FILE), "utf8")) as EngineShare;
    return typeof v?.answer === "string" && Array.isArray(v.products) ? v : undefined;
  } catch {
    return undefined;
  }
}
