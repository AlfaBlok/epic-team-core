/**
 * The clinic address: clinic calls go straight to the clinic records server, never through the main web server.
 *
 *   before  browser -> edge -> main web server (its proxy) -> forward -> clinic records server
 *   now     browser -> edge -> tunnel whose only connector runs on the clinic records server -> its public port
 *
 * With CLINIC_CALL_ORIGIN set (the clinic address, an https origin), every clinic page rendered on the clinic records
 * server sends what a call makes (its start, each tool step, its end with the transcript, the caller's follow-up page,
 * the invite box, the set-up call, boss mode) to that address. The same address also serves the clinic pages under the
 * public site's own shapes (/clinics/<slug>?k=, /carta/<CODE>, ...), so a clinic's patients need not touch the main web
 * server at all.
 *
 * Here, in the clinic records server's public app:
 *  - the public site's page shapes rewritten to the clinic routes (directPath); the payment page and the checkout are
 *    not among them (payments stay on the main server, no patient data);
 *  - the clinic site's static files (fonts, favicon, images) from its own copy (staticDir);
 *  - the browser voice library (@elevenlabs/client) and its resampler worklet, built into the release
 *    (scripts/build-clinic-lib.mjs, dist/clinic-lib), under /clinics/lib/: with the clinic address set, a clinic page
 *    loads them, its fonts and the clinic's own brand fonts from that address only, never from a public CDN or Google;
 *  - CORS for the pages still loaded from the public site (CLINIC_PAGE_ORIGINS, comma separated https origins);
 *  - the guards the main web server's proxy applied: 30 requests a minute a visitor, a body of at most 256 KB.
 * Unset (no CLINIC_CALL_ORIGIN): pages post to their own address, as before (the rollback).
 * CLINIC_PAGE_ALIASES ("demo=some-demo-clinic,ours=our-clinic"): short page names the public site maps to a clinic.
 */
import fs from "node:fs";
import path from "node:path";
import type { Context, Hono, Next } from "hono";
import { clientAddress } from "./clientAddress.js";

const ORIGIN = /^https:\/\/[a-z0-9.-]+$/i;
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;

/** the clinic address calls go to (no trailing slash), or "" when pages post to their own address. */
export function clinicCallOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const v = env.CLINIC_CALL_ORIGIN?.trim().replace(/\/+$/, "") ?? "";
  return ORIGIN.test(v) || LOCAL.test(v) ? v : "";
}

/** the base a clinic page's script posts to: absolute on the clinic address when set. */
export function clinicCallBase(rel: string, env: NodeJS.ProcessEnv = process.env): string {
  const o = clinicCallOrigin(env);
  return o && rel.startsWith("/") ? o + rel : rel;
}

/**
 * The origin that takes a clinic's payment (the public site, CLINIC_HOME_URL), or "" for the page's own address.
 * The clinic address never takes payments, so a payment page shown there sends its Start button here.
 */
export function clinicPayOrigin(env: NodeJS.ProcessEnv = process.env): string {
  try {
    const u = new URL(env.CLINIC_HOME_URL?.trim() ?? "");
    return ORIGIN.test(u.origin) || LOCAL.test(u.origin) ? u.origin : "";
  } catch {
    return "";
  }
}

/** pages loaded from these may post across to the clinic address. */
export function pageOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.CLINIC_PAGE_ORIGINS ?? "").split(",").map((x) => x.trim().replace(/\/+$/, "")).filter((x) => ORIGIN.test(x));
}

/** short page names (/clinics/<name>) mapped to a clinic slug. */
export function pageAliases(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of (env.CLINIC_PAGE_ALIASES ?? "").split(",")) {
    const [k, v] = pair.split("=").map((x) => x?.trim() ?? "");
    if (k && v && /^[a-z0-9-]{2,41}$/.test(k) && /^[a-z0-9-]{2,41}$/.test(v)) out[k] = v;
  }
  return out;
}

const SLUG = "[a-z0-9-]{2,41}";
/**
 * a public page shape -> the clinic route; undefined: not a page shape. `query` is the request's search params (the
 * trial and two-sided pages need their key).
 */
export function directPath(p: string, query: URLSearchParams, aliases: Record<string, string> = pageAliases()): string | undefined {
  const a = /^\/clinics\/([a-z0-9-]{2,41})$/.exec(p);
  if (a && aliases[a[1]!]) return `/api/public/clinic/${aliases[a[1]!]}`;
  let m = new RegExp(`^/clinics/(${SLUG})/(puesta-en-marcha|llamada)$`).exec(p);
  if (m) return `/api/public/clinic/${m[1]}/${m[2]}`;
  m = new RegExp(`^/clinics/(${SLUG})/demo$`).exec(p);
  if (m && /^[a-f0-9]{24}$/.test(query.get("k") ?? "")) return `/api/public/clinic/${m[1]}/demo`;
  m = new RegExp(`^/clinics/(${SLUG})$`).exec(p);
  if (m && /^[a-f0-9]{1,64}$/.test(query.get("k") ?? "")) return `/api/public/clinic/${m[1]}/trial`;
  m = /^\/carta(\/[A-Za-z0-9]{4,12})?$/.exec(p);
  if (m) return `/api/public/carta${m[1] ?? ""}`;
  return undefined;
}

/** a clinic page's own file (font, script) on the clinic address when set, else on the page's own address. */
export const clinicAsset = clinicCallBase;

/**
 * the browser voice library and the resampler it loads when the browser's sample rate differs, pinned; the
 * release builds both into dist/clinic-lib (scripts/build-clinic-lib.mjs, versions from package.json, a test keeps
 * them equal). The page imports the library with a public CDN only when no clinic address is set (the rollback,
 * clinic-de.sh direct-off: pages then post through the main web server as before).
 */
export const ELEVEN_CLIENT = { pkg: "@elevenlabs/client", version: "1.36.1" };
export const LIBSAMPLERATE = { pkg: "@alexanderolsen/libsamplerate-js", version: "2.1.2" };
export const LIB_FILES = {
  client: `elevenlabs-client-${ELEVEN_CLIENT.version}.js`,
  worklet: `libsamplerate-${LIBSAMPLERATE.version}.worklet.js`,
} as const;
export const LIB_FILE = /^\/clinics\/lib\/(elevenlabs-client-\d+\.\d+\.\d+\.js|libsamplerate-\d+\.\d+\.\d+\.worklet\.js)$/;
/**
 * a page's font and favicon addresses (CSS url(/fonts/...), url(/clinics/fonts/...), a preload or icon href) on the clinic
 * address when set;
 * unchanged otherwise. One pass over the page's head, so every clinic page shares it.
 */
export function clinicFonts(html: string, env: NodeJS.ProcessEnv = process.env): string {
  const o = clinicCallOrigin(env);
  return o ? html.replace(/(url\(|href=")(\/(?:clinics\/)?fonts\/|\/clinics\/favicon-)/g, (_m, a: string, b: string) => `${a}${o}${b}`) : html;
}

/** the house font the plain clinic pages use (served by the clinic records server, PUBLIC_PATHS). */
const HOUSE_FONT = /^\/fonts\/inter-(400|600)\.woff2$/;
export const ELEVEN_CDN_URL = `https://cdn.jsdelivr.net/npm/${ELEVEN_CLIENT.pkg}@${ELEVEN_CLIENT.version}/+esm`;

/** where a clinic page loads the voice library (and its resampler: undefined keeps the library's own default). */
export function voiceLib(env: NodeJS.ProcessEnv = process.env): { client: string; worklet?: string } {
  const o = clinicCallOrigin(env);
  if (!o) return { client: ELEVEN_CDN_URL };
  return { client: `${o}/clinics/lib/${LIB_FILES.client}`, worklet: `${o}/clinics/lib/${LIB_FILES.worklet}` };
}

/** the clinic site's static files a clinic page loads (the landing page itself stays on the public site). */
export const STATIC_FILE = /^\/clinics\/(fonts\/[a-z0-9-]+\.woff2|img\/[a-z0-9-]+\.(webp|png|jpg|svg)|favicon-(32|180)\.png|mark(-light)?\.svg|(base|page|tokens)\.css)$/;
const TYPES: Record<string, string> = { woff2: "font/woff2", webp: "image/webp", png: "image/png", jpg: "image/jpeg", svg: "image/svg+xml", css: "text/css; charset=utf-8" };

/** the page shapes the clinic address answers before they are rewritten. */
export const DIRECT_PATHS = new RegExp(`^/clinics/?$|^/clinics/${SLUG}(/(puesta-en-marcha|llamada|demo|trial))?$|^/carta(/[A-Za-z0-9]{4,12})?$`);

export interface DirectOpts {
  /** the clinic site's folder (fonts, favicon, images). */
  staticDir?: () => string | undefined;
  /** the release's built voice library (dist/clinic-lib). */
  libDir?: () => string | undefined;
  /** where /clinics/ (the landing page) sends a visitor: the public site's own. */
  home?: () => string | undefined;
  origins?: () => string[];
  now?: () => number;
  perMinute?: number;
  maxBody?: number;
}

/** guards, CORS, the landing redirect and static files on the clinic records server's public app; call before its routes. */
export function mountDirect(app: Hono, o: DirectOpts = {}) {
  const now = o.now ?? Date.now;
  const perMinute = o.perMinute ?? 30;
  const maxBody = o.maxBody ?? 262_144;
  const origins = o.origins ?? (() => pageOrigins());
  const seen = new Map<string, number[]>();
  const allowed = (c: Context) => {
    const origin = c.req.header("origin");
    return origin && origins().includes(origin) ? origin : undefined;
  };
  const cors = (c: Context) => {
    const origin = allowed(c);
    if (!origin) return;
    c.header("Access-Control-Allow-Origin", origin);
    c.header("Vary", "Origin");
  };
  app.use("*", async (c: Context, next: Next) => {
    // a page on the public site asks first before it posts JSON across
    if (c.req.method === "OPTIONS") {
      const origin = allowed(c);
      if (!origin) return c.body(null, 403);
      return c.body(null, 204, {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "GET, POST",
        "Access-Control-Allow-Headers": "content-type",
        "Access-Control-Max-Age": "600",
        Vary: "Origin",
      });
    }
    // a page's own files (fonts, images, the voice library: up to ten a page load) do not count against the visitor's
    // 30 a minute; every page, call and tool step still does.
    // They are public files, so any site may read them: the edge caches them whichever page asked first.
    if (c.req.method === "GET" && (STATIC_FILE.test(c.req.path) || LIB_FILE.test(c.req.path) || HOUSE_FONT.test(c.req.path))) {
      await next();
      c.header("Access-Control-Allow-Origin", "*");
      return;
    }
    const peer = (c.env as any)?.incoming?.socket?.remoteAddress as string | undefined;
    // her server tool steps come from ElevenLabs' few addresses: counted per clinic, with room for many calls
    const hook = /^\/api\/public\/clinic\/([a-z0-9-]{2,41})\/hook\/[a-z_]{2,40}$/.exec(c.req.path);
    const who = (hook ? `hook|${hook[1]}|` : "") + clientAddress(peer, (n) => c.req.header(n));
    const t = now();
    const hits = (seen.get(who) ?? []).filter((x) => t - x < 60_000);
    if (hits.length >= (hook ? perMinute * 8 : perMinute)) {
      seen.set(who, hits);
      cors(c);
      return c.json({ error: { code: "rate_limited", message: "Too many requests. Try again in a minute." } }, 429);
    }
    hits.push(t);
    seen.set(who, hits);
    if (seen.size > 5000) for (const [k, v] of seen) if (!v.length || t - v[v.length - 1]! >= 60_000) seen.delete(k);
    if (Number(c.req.header("content-length") ?? 0) > maxBody) {
      cors(c);
      return c.json({ error: { code: "too_large", message: "Too large." } }, 413);
    }
    await next();
    cors(c);
  });
  const landing = (c: Context) => {
    const h = o.home?.()?.replace(/\/+$/, "");
    return h && ORIGIN.test(h) ? c.redirect(`${h}/clinics/`, 302) : c.json({ error: { code: "not_found", message: "Not here." } }, 404);
  };
  app.get("/clinics/", landing);
  app.get("/clinics", landing);
  app.get("/clinics/:slug/trial", (c) => {
    const slug = c.req.param("slug");
    if (!new RegExp(`^${SLUG}$`).test(slug)) return c.json({ error: { code: "not_found", message: "Not here." } }, 404);
    return c.redirect(`/clinics/${slug}${new URL(c.req.url).search}`, 301);
  });
  app.get("/clinics/lib/*", async (c, next) => {
    const p = c.req.path;
    if (!LIB_FILE.test(p)) return next();
    const dir = o.libDir?.();
    const f = dir ? path.resolve(dir, path.basename(p)) : undefined;
    if (!f || !fs.existsSync(f)) return c.json({ error: { code: "not_found", message: "Not here." } }, 404);
    return c.body(fs.readFileSync(f), 200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=31536000, immutable" });
  });
  app.get("/clinics/*", async (c, next) => {
    const p = c.req.path;
    if (!STATIC_FILE.test(p)) return next();
    const dir = o.staticDir?.();
    const f = dir ? path.resolve(dir, p.slice("/clinics/".length)) : undefined;
    if (!f || !f.startsWith(path.resolve(dir!) + path.sep) || !fs.existsSync(f)) return c.json({ error: { code: "not_found", message: "Not here." } }, 404);
    return c.body(fs.readFileSync(f), 200, { "content-type": TYPES[path.extname(f).slice(1)] ?? "application/octet-stream", "cache-control": "public, max-age=3600" });
  });
}

/** the page shapes rewritten in place (on the outer app's fetch), so the public site's addresses work on the clinic address. */
export function rewriteDirect(req: Request, aliases: Record<string, string> = pageAliases()): Request {
  if (req.method !== "GET" && req.method !== "HEAD") return req;
  const u = new URL(req.url);
  const to = directPath(u.pathname, u.searchParams, aliases);
  if (!to) return req;
  u.pathname = to;
  return new Request(u.toString(), req);
}
