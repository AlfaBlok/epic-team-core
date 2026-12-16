/**
 * A moved site's old address is never shown on the new one: the owner on the new site should never meet a link to the old.
 *
 * The team site and the social site moved to their products' customer sites (gate.ts teamMovedTo, socialMovedTo): a page
 * load on the old address answers a 302 to the same path and query on the new one. Hundreds of links stored before the
 * move (page lists, review cards, scorecards, objectives) still name the old addresses. On a customer site every JSON
 * answer and the app page name the new address instead: the same link, one hop shorter, so nothing it opens changes.
 * The old sites themselves, agents and scripts read the stored text unchanged. Off when nothing has moved.
 */
import type { Context, MiddlewareHandler } from "hono";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { hostOf, sites } from "../identity.js";
import { customerHosts, requestHost, socialHosts, socialMovedTo, teamMovedTo } from "./gate.js";

/** [old host, new host] pairs: the team site to its moved-to address, each social host to the social one. */
export function retiredHosts(env: NodeJS.ProcessEnv = process.env): Array<[string, string]> {
  const customers = customerHosts(env);
  const out = new Map<string, string>();
  const add = (from: string | undefined, to: string | undefined) => {
    const f = (from ?? "").trim().toLowerCase();
    if (f && to && f !== to && !customers.has(f) && f.includes(".")) out.set(f, to);
  };
  const teamTo = teamMovedTo(env);
  add(hostOf(sites().teamUrl), teamTo);
  if (env.CONSOLE_TEAM_URL) add(hostOf(env.CONSOLE_TEAM_URL), teamTo);
  const socialTo = socialMovedTo(env);
  for (const h of socialHosts(env)) add(h, socialTo);
  if (env.CONSOLE_SOCIAL_URL) add(hostOf(env.CONSOLE_SOCIAL_URL), socialTo);
  return [...out];
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** a renamer for the pairs: a whole host name only (never inside a longer name or an email address). */
export function renamer(pairs: Array<[string, string]>): (text: string) => string {
  if (!pairs.length) return (t) => t;
  const to = new Map(pairs);
  const re = new RegExp(`(?<![\\w.@-])(${pairs.map(([f]) => escape(f)).join("|")})(?![\\w-]|\\.[\\w-])`, "gi");
  return (text) => text.replace(re, (m) => to.get(m.toLowerCase()) ?? m);
}

/** the JSON answers on a customer site name the new addresses (registered inside the ETag and gzip layer). */
export function retiredLinks(env: NodeJS.ProcessEnv = process.env): MiddlewareHandler {
  const pairs = retiredHosts(env);
  const rename = renamer(pairs);
  const customers = customerHosts(env);
  return async function retiredLinksMw(c: Context, next) {
    await next();
    if (!pairs.length) return;
    const host = requestHost((n) => c.req.header(n));
    if (!host || !customers.has(host)) return;
    const res = c.res;
    if (!res.body || !(res.headers.get("Content-Type") ?? "").startsWith("application/json")) return;
    // a kept answer comes packed once (keptJson sendPrepared): unpack it, and when a name changes the outer layer packs
    // and tags it again (leanJson); an unchanged one goes out exactly as it came
    const enc = (res.headers.get("Content-Encoding") ?? "").trim().toLowerCase();
    if (enc && enc !== "gzip" && enc !== "br") return;
    const raw = Buffer.from(await res.arrayBuffer());
    const text = (enc === "gzip" ? gunzipSync(raw) : enc === "br" ? brotliDecompressSync(raw) : raw).toString("utf8");
    const out = rename(text);
    const headers = new Headers(res.headers);
    headers.delete("Content-Length");
    if (out !== text) {
      headers.delete("ETag");
      headers.delete("Content-Encoding");
    }
    // Hono's res setter copies the old answer's headers onto the new one (a stale Content-Length among them): drop it first
    c.res = undefined as unknown as Response;
    c.res = new Response(out !== text ? out : new Uint8Array(raw), { status: res.status, headers });
  };
}
