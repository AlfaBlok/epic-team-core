/**
 * he adds a site to Browser auth himself and hands its session to the team from his own browser, with one tap
 * and no terminal line (his chat 7 Dec: "in browser auth how do I add leboncoin.* for example? UI doesn't allow to add
 * new ones??").
 *
 * The "Send to team" bookmark runs on the site he has open (leboncoin.fr, already past its bot check in his browser).
 * It reads the cookies that page can see and opens this console's receive page with them in the URL fragment: a
 * fragment never leaves his browser and is wiped from the address bar at once. The receive page, signed in as him,
 * starts a one-time sync for the site and uploads them to the Team Browser through the existing one-time upload.
 * Cookies the site hides from pages (httpOnly logins) are not readable this way; the bot-check cookie a site like
 * leboncoin needs (DataDome's `datadome`) is.
 */

/** The receive page's path in the console. */
export const RECEIVE_PATH = "/auth/receive";
/** Where the Add site box keeps the sites waiting for his browser (this browser only; the sync itself is server-side). */
export const PENDING_KEY = "browser-auth-pending-sites";

/** Second-level labels that are part of the public suffix in the common two-label TLDs (co.uk, com.mx, …). */
const SUFFIX_2ND = new Set(["co", "com", "org", "net", "gov", "ac", "edu", "gob", "ne", "or"]);

/** Lowercase host without scheme, path, port or leading/trailing dots; "" for junk. */
export function hostOf(input: string): string {
  let h = input.trim().toLowerCase();
  h = h.replace(/^[a-z]+:\/\//, "");
  h = h.split(/[/?#]/)[0];
  h = h.replace(/:\d+$/, "");
  return h.replace(/^\.+/, "").replace(/\.+$/, "");
}

/** The site's own domain: www.leboncoin.fr → leboncoin.fr, www.amazon.co.uk → amazon.co.uk. */
export function baseDomain(host: string): string {
  const labels = hostOf(host).split(".").filter(Boolean);
  if (labels.length <= 2) return labels.join(".");
  const tld = labels[labels.length - 1];
  const second = labels[labels.length - 2];
  const n = tld.length === 2 && SUFFIX_2ND.has(second) ? 3 : 2;
  return labels.slice(-n).join(".");
}

/**
 * What he typed in the Add site box as the Team Browser's pattern, or an error in plain words.
 * leboncoin.fr → *.leboncoin.fr; leboncoin.* → *.leboncoin.* (every leboncoin country and its www); *.x.com stays.
 */
export function patternFromInput(input: string): { pattern: string } | { error: string } {
  const h = hostOf(input);
  if (!h) return { error: "Type a site, like leboncoin.fr or leboncoin.*" };
  const labels = h.split(".");
  if (labels.length < 2) return { error: `"${input.trim()}": add the ending, like leboncoin.fr or leboncoin.*` };
  if (labels.some((l) => l !== "*" && !/^[a-z0-9-]+$/.test(l))) return { error: `"${input.trim()}": only letters, digits, dashes, dots and *` };
  if (!labels.slice(0, -1).some((l) => l !== "*")) return { error: `"${input.trim()}" is too broad` };
  // a bare domain also covers its www and other subdomains, where the site really lives.
  const pattern = labels[0] === "*" ? h : `*.${labels[0] === "www" ? labels.slice(1).join(".") : h}`;
  return { pattern };
}

/** Same rule as the Team Browser's patterns.ts: does a host fall under the pattern? */
export function patternMatches(pattern: string, host: string): boolean {
  const labels = hostOf(pattern).split(".");
  let re = "";
  labels.forEach((l, i) => {
    const last = i === labels.length - 1;
    if (l === "*" && i === 0) re += "(?:[a-z0-9-]+\\.)*";
    else if (l === "*" && last) re += "(?:[a-z0-9-]+)(?:\\.[a-z0-9-]+)*";
    else re += (l === "*" ? "[a-z0-9-]+" : l.replace(/-/g, "\\-")) + (last ? "" : "\\.");
  });
  const h = hostOf(host);
  return !!h && new RegExp(`^${re}$`).test(h);
}

/** The pattern a send from `host` syncs: a waiting or listed one that covers it, else *.<its domain>. */
export function patternForHost(host: string, known: string[]): string {
  return known.find((p) => patternMatches(p, host)) ?? `*.${baseDomain(host)}`;
}

export interface UploadCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: "Lax";
}

/** document.cookie ("a=1; b=2") as the Team Browser's upload cookies for the site's domain (session cookies). */
export function parseCookieString(raw: string, host: string): UploadCookie[] {
  const domain = "." + baseDomain(host);
  const out = new Map<string, UploadCookie>();
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    const name = part.slice(0, i).trim();
    if (!name || name.length > 4096) continue;
    const value = part.slice(i + 1).trim();
    out.set(name, { name, value: value.slice(0, 16384), domain, path: "/", expires: -1, httpOnly: false, secure: true, sameSite: "Lax" });
  }
  return [...out.values()];
}

/** What the bookmark put in the fragment: the host it ran on and that page's cookies. */
export function parseReceiveHash(hash: string): { host: string; cookies: string } | undefined {
  const p = new URLSearchParams(hash.replace(/^#/, ""));
  const host = hostOf(p.get("h") ?? "");
  const cookies = p.get("c") ?? "";
  if (!host || !host.includes(".")) return undefined;
  return { host, cookies };
}

/**
 * The bookmark's code: on the site he has open, open this console's receive page in a new tab with the host and the
 * cookies in the fragment (never in the query, so no server or log sees them). A new tab keeps the site open.
 */
export function bookmarkletHref(origin: string): string {
  const target = JSON.stringify(origin.replace(/\/+$/, "") + RECEIVE_PATH + "#");
  const js = `(function(){var u=${target}+new URLSearchParams({h:location.hostname,c:document.cookie}).toString();var w=window.open(u,"_blank");if(!w)location.href=u;})()`;
  return "javascript:" + encodeURIComponent(js);
}

export interface PendingSite {
  pattern: string;
  addedAt: string;
}

export function readPending(): PendingSite[] {
  try {
    const v = JSON.parse(localStorage.getItem(PENDING_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => x && typeof x.pattern === "string") : [];
  } catch {
    return [];
  }
}

export function writePending(list: PendingSite[]): void {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify(list));
  } catch {
    /* private window: the list just does not persist */
  }
}
