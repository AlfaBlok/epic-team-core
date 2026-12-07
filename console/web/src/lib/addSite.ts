/**
 * he adds a site to Browser auth himself (his chat 7 Dec: "in browser auth how do I add leboncoin.* for example? UI
 * doesn't allow to add new ones??") and syncs it from his Mac with the one-line command he runs, as before (his card
 * note 7 Dec 13:20Z: "This was supposed to be like a CLI thing that I run"). This file turns what he types into the
 * Team Browser's pattern and keeps the sites waiting on this page.
 */

/** Where the Add site box keeps the sites waiting for his Mac (this browser only). */
export const PENDING_KEY = "browser-auth-pending-sites";

/** Lowercase host without scheme, path, port or leading/trailing dots; "" for junk. */
export function hostOf(input: string): string {
  let h = input.trim().toLowerCase();
  h = h.replace(/^[a-z]+:\/\//, "");
  h = h.split(/[/?#]/)[0];
  h = h.replace(/:\d+$/, "");
  return h.replace(/^\.+/, "").replace(/\.+$/, "");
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

export interface PendingSite {
  pattern: string;
  addedAt: string;
  /** the one-time sync its command carries (valid 10 minutes); a fresh one is made when it is gone. */
  token?: string;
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
