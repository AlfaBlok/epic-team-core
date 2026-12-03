import type { Context, Hono } from "hono";
import { DEFAULT_TENANT, type DB } from "./db.js";
import { currentAuth } from "./auth/identity.js";
import { platformOwner } from "./auth/owner.js";
import { isHomeOwnerDoor } from "./auth/routeScope.js";
import type { Clinic } from "./clinicDemo.js";
import { clinicOfWorkspace } from "./clinicWorkspace.js";
import { signedOutBrowser } from "./clinicCalendar.js";

/**
 * Every workspace on the engine and the people in it, for the platform owner only (his words, 3 Dec 2026, note
 * e-25438b: "is there an admin panel for Epic Clinic so that I can see the number of users that exist on the system?"
 * and "they should kind of give me permission during the first ... during the setup period to access ... their inbox
 * ... and then I will remove myself").
 *
 *   GET  /api/admin/workspaces              the page (or JSON): each workspace, its product line, plan, people, clinic
 *   POST /api/admin/workspaces/<ws>/join    the owner's own login becomes a member of that workspace (setup period)
 *   POST /api/admin/workspaces/<ws>/leave   and leaves it again
 *
 * Only the home world's owner login (platformOwner, or his own login through the customer site's door, isHomeOwnerDoor):
 * any other world, a home member, another door login and agent tokens get 404, so the page does not say it exists.
 * Join and leave touch his own membership only, never anyone else's.
 */

export interface WorkspaceAdminDeps {
  db: DB;
  clinics: () => Map<string, Clinic>;
}

export interface WorkspaceRow {
  id: string;
  name: string;
  line: string;
  plan: string;
  createdAt: string;
  people: { email: string; role: string; since: string }[];
  clinic?: { slug: string; name: string; receptionist?: string };
  /** the owner's own login is a member here */
  joined: boolean;
}

const LINE_NAMES: Record<string, string> = { leads: "Epic Leads", clinic: "EpicDesk Clinic" };
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

export function listWorkspaces(db: DB, clinics: Map<string, Clinic>, me?: string): WorkspaceRow[] {
  const hasLines = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'workspace_lines'").get();
  const lines = new Map<string, string>(hasLines ? (db.prepare("SELECT tenant_id, line FROM workspace_lines").all() as { tenant_id: string; line: string }[]).map((r) => [r.tenant_id, r.line]) : []);
  const people = db
    .prepare("SELECT m.tenant_id, u.id user_id, u.email, m.role, m.created_at FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.disabled_at IS NULL ORDER BY m.created_at")
    .all() as { tenant_id: string; user_id: string; email: string; role: string; created_at: string }[];
  const tenants = db.prepare("SELECT id, name, skin, plan, created_at FROM tenants ORDER BY created_at DESC, id").all() as { id: string; name: string; skin: string; plan: string; created_at: string }[];
  return tenants.map((t) => {
    const cl = clinicOfWorkspace(clinics, t.id);
    const mine = people.filter((p) => p.tenant_id === t.id);
    const line = t.id === DEFAULT_TENANT ? "Home" : (LINE_NAMES[lines.get(t.id) ?? ""] ?? (t.skin === "social" ? "Social" : "Team"));
    return {
      id: t.id,
      name: t.name,
      line,
      plan: t.plan,
      createdAt: t.created_at,
      people: mine.map((p) => ({ email: p.email, role: p.role, since: p.created_at })),
      ...(cl ? { clinic: { slug: cl.slug, name: cl.clinic, ...(cl.receptionist ? { receptionist: cl.receptionist } : {}) } } : {}),
      joined: !!me && mine.some((p) => p.user_id === me),
    };
  });
}

function page(rows: WorkspaceRow[], note?: string): string {
  const customers = rows.filter((r) => r.line !== "Home");
  const users = new Set(customers.flatMap((r) => r.people.map((p) => p.email.toLowerCase())));
  const byLine = new Map<string, number>();
  for (const r of customers) byLine.set(r.line, (byLine.get(r.line) ?? 0) + 1);
  const tiles = [`<div><b>${customers.length}</b><span>workspaces</span></div>`, `<div><b>${users.size}</b><span>people</span></div>`, ...[...byLine].map(([l, n]) => `<div><b>${n}</b><span>${esc(l)}</span></div>`)].join("");
  const cards = rows
    .map((r) => {
      const ppl = r.people.length ? r.people.map((p) => `<li>${esc(p.email)} <span class="muted">${esc(p.role)} since ${esc(p.since.slice(0, 10))}</span></li>`).join("") : '<li class="muted">nobody yet</li>';
      const act =
        r.line === "Home"
          ? ""
          : `<form method="post" action="/api/admin/workspaces/${esc(encodeURIComponent(r.id))}/${r.joined ? "leave" : "join"}"><button class="btn${r.joined ? " ghost" : ""}" type="submit">${r.joined ? "Leave" : "Join for setup"}</button></form>`;
      return `<article id="${esc(r.id)}"><header><div><h2>${esc(r.clinic?.name ?? r.name)}</h2><p class="muted">${esc(r.line)} · plan ${esc(r.plan)} · made ${esc(r.createdAt.slice(0, 10))}${r.clinic?.receptionist ? ` · receptionist ${esc(r.clinic.receptionist)}` : ""}${r.joined ? " · <b>you are in</b>" : ""}</p></div>${act}</header><ul>${ppl}</ul><p class="muted id">${esc(r.id)}</p></article>`;
    })
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Every workspace</title>
<style>:root{--paper:#f6f3ec;--ink:#1c1b19;--muted:#6b675f;--line:#d9d3c7;--green:#1f5c45}
@media (prefers-color-scheme:dark){:root{--paper:#171614;--ink:#ece8df;--muted:#a19c92;--line:#36332e;--green:#5fb38f}}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:760px;margin:0 auto;padding:28px 16px 48px}h1{font-size:26px;margin:0 0 4px;font-weight:600}h2{font-size:18px;margin:0;font-weight:600}
.muted{color:var(--muted)}.tiles{display:flex;gap:10px;flex-wrap:wrap;margin:16px 0 22px}.tiles div{border:1px solid var(--line);padding:10px 14px;min-width:110px}
.tiles b{display:block;font-size:26px;font-weight:600}.tiles span{color:var(--muted);font-size:14px}
article{border-top:1px solid var(--line);padding:14px 0}article header{display:flex;justify-content:space-between;gap:12px;align-items:flex-start;flex-wrap:wrap}
article p{margin:2px 0 0;font-size:14px}article ul{margin:8px 0 0;padding-left:18px;font-size:15px;overflow-wrap:anywhere}.id{font-size:12px;overflow-wrap:anywhere}
.btn{background:var(--green);color:#fff;border:0;padding:9px 14px;font:inherit;font-weight:600;cursor:pointer}.ghost{background:none;color:var(--ink);border:1px solid var(--line)}
</style></head><body><main><h1>Every workspace</h1><p class="muted">Only you see this page. Join a workspace during its setup, leave it after.</p>${note ? `<p><b>${esc(note)}</b></p>` : ""}<div class="tiles">${tiles}</div>${cards}</main></body></html>`;
}

/** the page any other signed-in browser gets: whose page this is, nothing listed. */
function notYours(): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Every workspace</title>
<style>:root{--paper:#f6f3ec;--ink:#1c1b19;--muted:#6b675f}@media (prefers-color-scheme:dark){:root{--paper:#171614;--ink:#ece8df;--muted:#a19c92}}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}main{max-width:640px;margin:0 auto;padding:28px 16px}h1{font-size:26px;font-weight:600;margin:0 0 6px}</style>
</head><body><main><h1>Every workspace</h1><p>This page is for the platform owner's own login. You are signed in as someone else here: sign out, then sign in with your own login.</p><p class="muted"><a href="/login">Sign in</a></p></main></body></html>`;
}

export function mountWorkspaceAdmin(api: Hono, d: WorkspaceAdminDeps) {
  const notFound = (c: Context) => c.json({ error: { code: "not_found", message: "Not found." } }, 404);
  const owner = () => {
    if (platformOwner()) return true;
    const i = currentAuth()?.identity;
    return !!i && isHomeOwnerDoor(i);
  };
  const meId = () => {
    const i = currentAuth()?.identity;
    return i?.kind === "session" ? i.userId : undefined;
  };
  api.get("/admin/workspaces", (c) => {
    if (signedOutBrowser(c)) return c.redirect("/login?next=%2Fapi%2Fadmin%2Fworkspaces", 302);
    // another login in a browser (a customer workspace's, an agent's): say whose page it is, list nothing
    if (!owner() && !(c.req.header("accept") ?? "").includes("application/json")) return c.html(notYours(), 200);
    if (!owner()) return notFound(c);
    c.header("cache-control", "no-store");
    const rows = listWorkspaces(d.db, d.clinics(), meId());
    if ((c.req.header("accept") ?? "").includes("text/html")) return c.html(page(rows, c.req.query("joined") ? "Joined. Switch to it from your workspace list." : c.req.query("left") ? "Left." : undefined));
    return c.json({ workspaces: rows });
  });
  const change = (join: boolean) => async (c: Context) => {
    if (!owner()) return notFound(c);
    const me = meId();
    if (!me) return c.json({ error: { code: "session_only", message: "Sign in as yourself to join or leave a workspace." } }, 403);
    const id = c.req.param("id") ?? "";
    if (id === DEFAULT_TENANT || !d.db.prepare("SELECT 1 FROM tenants WHERE id = ?").get(id)) return notFound(c);
    const was = d.db.prepare("SELECT role FROM memberships WHERE user_id = ? AND tenant_id = ?").get(me, id) as { role: string } | undefined;
    if (join && !was) d.db.prepare("INSERT INTO memberships (user_id, tenant_id, role, created_at) VALUES (?, ?, 'member', ?)").run(me, id, new Date().toISOString());
    // leave: only a membership he took with Join (a member), never an owner's own workspace
    if (!join && was?.role === "member") {
      d.db.prepare("DELETE FROM memberships WHERE user_id = ? AND tenant_id = ?").run(me, id);
      d.db.prepare("DELETE FROM sessions WHERE user_id = ? AND tenant_id = ?").run(me, id);
    }
    console.log(`workspace admin: ${join ? "joined" : "left"} ${id}`);
    if ((c.req.header("content-type") ?? "").includes("json")) return c.json({ ok: true, joined: join });
    return c.redirect(`/api/admin/workspaces?${join ? "joined" : "left"}=1#${encodeURIComponent(id)}`, 303);
  };
  api.post("/admin/workspaces/:id/join", change(true));
  api.post("/admin/workspaces/:id/leave", change(false));
}
