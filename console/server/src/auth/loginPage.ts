import { hostOf, sites, socialProduct } from "../identity.js";

/**
 * the login page (GET /login), served by the server so it works with CONSOLE_AUTH=on before and apart from the web
 * build. Three states: log in; pick a world (a login in several); set a password from a one-time setup link (?setup=…);
 * plus a one-time world switch link from the other host (#handoff=…; was ?handoff=), which asks "Continue as <email>
 * into <world>" and is redeemed only on that click, so a link someone else made never signs this browser in by itself.
 * No secrets in the page; it posts JSON to /api/access/*.
 * on the customer sites (cloud.epicteam.app, app.social.app) it also shows Continue with Google and GitHub
 * (auth/oauth.ts; only the ones whose app is set up), which sign in or make a new account; a login in several worlds picks
 * one (#pick=…, a one-time link in the fragment); a failed hop back from the provider says why (?oauth_error=…).
 */
/** the login page, built at call time: its addresses come from the sites in force (identity.ts) */
export const LOGIN_PAGE = (): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Log in · EpicTeam</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/favicon-32.png" type="image/png" sizes="32x32">
<link rel="icon" href="/favicon-16.png" type="image/png" sizes="16x16">
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<meta name="theme-color" content="#09090b" media="(prefers-color-scheme: dark)">
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<link rel="manifest" href="/manifest.webmanifest">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="EpicTeam">
<meta property="og:type" content="website">
<meta property="og:site_name" content="EpicTeam">
<meta property="og:url" content="${sites().teamUrl}/">
<meta property="og:title" content="EpicTeam">
<meta property="og:description" content="The agent team's console. Goals, reviews and asks in one place.">
<meta property="og:image" content="${sites().teamUrl}/og-image.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="EpicTeam">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="EpicTeam">
<meta name="twitter:description" content="The agent team's console. Goals, reviews and asks in one place.">
<meta name="twitter:image" content="${sites().teamUrl}/og-image.png">
<style>
  :root{color-scheme:light dark;font-family:system-ui,-apple-system,sans-serif}
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:Canvas;color:CanvasText;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom);box-sizing:border-box}
  html{background:Canvas}
  main{box-sizing:border-box;width:min(360px,92vw);padding:24px;border:1px solid color-mix(in srgb,CanvasText 15%,transparent);border-radius:12px}
  h1{font-size:20px;margin:0 0 16px}
  label{display:block;font-size:14px;margin:12px 0 4px}
  input,select,button{width:100%;box-sizing:border-box;font:inherit;padding:10px;border-radius:8px;border:1px solid color-mix(in srgb,CanvasText 25%,transparent);background:Canvas;color:CanvasText}
  button{margin-top:16px;background:CanvasText;color:Canvas;border:0;cursor:pointer}
  p.err{color:#c62828;font-size:14px;min-height:1em;overflow-wrap:anywhere}
  .brand{display:flex;align-items:center;gap:10px;margin:0 0 20px;font-size:18px;font-weight:600;letter-spacing:-0.02em}
  [hidden]{display:none}
  p.links{display:flex;flex-direction:column;gap:8px;margin:16px 0 0;font-size:14px}
  p.links a{color:inherit}
  p.links[hidden]{display:none}
  p.note.ok{color:CanvasText;background:color-mix(in srgb,#16a34a 12%,transparent);border-radius:8px;padding:10px;margin-top:12px}
  a.oauth{display:flex;align-items:center;justify-content:center;gap:10px;margin-top:10px;padding:10px;border-radius:8px;border:1px solid color-mix(in srgb,CanvasText 25%,transparent);color:CanvasText;text-decoration:none;font-weight:500}
  a.oauth:hover{background:color-mix(in srgb,CanvasText 6%,transparent)}
  p.note{font-size:14px;margin:4px 0 0;color:color-mix(in srgb,CanvasText 70%,transparent)}
  .or{display:flex;align-items:center;gap:10px;margin:18px 0 0;font-size:13px;color:color-mix(in srgb,CanvasText 55%,transparent)}
  .or::before,.or::after{content:"";flex:1;border-top:1px solid color-mix(in srgb,CanvasText 15%,transparent)}
</style></head>
<body><main>
  <div class="brand"><img src="/favicon.svg" width="32" height="32" alt=""><span data-brand-name>EpicTeam</span></div>
  <section id="oauth" hidden><h1 id="oauthTitle">Log in</h1><p class="note" id="oauthNote" hidden></p><div id="oauthButtons"></div><p class="err" id="errOauth"></p><div class="or">or with email and password</div></section>
  <form id="pick" hidden><h1>Pick a workspace</h1><p id="pickWho">You belong to several workspaces.</p>
    <label for="pickTenant">Workspace</label><select id="pickTenant"></select>
    <button type="submit">Continue</button><p class="err" id="err4"></p>
    <p><a href="/login">Sign in again</a></p>
  </form>
  <form id="login"><h1 id="loginTitle">Log in</h1>
    <label for="email">Email</label><input id="email" name="email" type="email" autocomplete="username" required>
    <label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required>
    <label for="tenant" hidden id="tenantLabel">Workspace</label><select id="tenant" name="tenant" hidden></select>
    <button type="submit">Log in</button><p class="err" id="err"></p>
    <p class="links" id="emailLinks" hidden><a href="#" id="toForgot">Forgot your password?</a><a href="#" id="toSignup">New here? Sign up with email</a></p>
  </form>
  <form id="signup" hidden><h1>Sign up with email</h1>
    <label for="suEmail">Email</label><input id="suEmail" type="email" autocomplete="email" required>
    <label for="suName">Your name (optional)</label><input id="suName" autocomplete="name" maxlength="120">
    <label for="suPw">Password (12+ characters)</label><input id="suPw" type="password" autocomplete="new-password" minlength="12" required>
    <button type="submit" id="suGo">Send me a confirm link</button><p class="err" id="errSu"></p><p class="note ok" id="okSu" hidden></p>
    <p class="links"><a href="/login" class="toLogin">I have an account: log in</a></p>
  </form>
  <form id="forgot" hidden><h1>Reset your password</h1>
    <label for="fgEmail">Email</label><input id="fgEmail" type="email" autocomplete="email" required>
    <button type="submit" id="fgGo">Send me a reset link</button><p class="err" id="errFg"></p><p class="note ok" id="okFg" hidden></p>
    <p class="links"><a href="/login" class="toLogin">Back to log in</a></p>
  </form>
  <form id="reset" hidden><h1>Set a new password</h1>
    <label for="rsPw1">New password (12+ characters)</label><input id="rsPw1" type="password" autocomplete="new-password" minlength="12" required>
    <label for="rsPw2">Again</label><input id="rsPw2" type="password" autocomplete="new-password" minlength="12" required>
    <button type="submit">Save new password</button><p class="err" id="errRs"></p>
  </form>
  <section id="making" hidden><h1>Your workspace is being made</h1><p class="note" id="mkNote">We are setting up your own space. This takes about two minutes the first time: keep this page open, it opens by itself when it is ready.</p>
    <p class="note" id="mkTime" aria-live="polite"></p><p class="err" id="errMk"></p>
    <p class="links" id="mkBack" hidden><a href="/login" class="toLogin">Back to sign in</a></p>
  </section>
  <section id="confirm" hidden><h1>Confirming your email</h1><p class="note" id="cfNote">One moment…</p><p class="err" id="errCf"></p>
    <p class="links" id="cfBack" hidden><a href="/login" class="toLogin">Back to log in</a></p>
  </section>
  <form id="handoff" hidden><h1>Switch workspace</h1>
    <p id="hoWho">Checking the switch link…</p>
    <button type="submit" id="hoGo" hidden>Continue</button><p class="err" id="err3"></p>
    <p><a href="/login">Not you? Log in instead</a></p>
  </form>
  <form id="setup" hidden><h1>Set your password</h1>
    <label for="pw1">New password (12+ characters)</label><input id="pw1" type="password" autocomplete="new-password" minlength="12" required>
    <label for="pw2">Again</label><input id="pw2" type="password" autocomplete="new-password" minlength="12" required>
    <button type="submit">Save password</button><p class="err" id="err2"></p>
  </form>
</main>
<script>
  // the brand family name of this host (the social host is the social product's).
  if (location.hostname === ${JSON.stringify(hostOf(sites().socialUrl))}) document.title = ${JSON.stringify(`Log in · ${socialProduct()}`)};
  const q = new URLSearchParams(location.search);
  // a path on this site only: no "//", no backslash, no space or control character anywhere (a browser drops tabs
  // and reads a backslash as a slash, so "/<tab>/x" and "/<backslash>x" would leave the site); same rule as oauth.ts safeNext.
  const okNext = (v) => !!v && v[0] === "/" && v[1] !== "/" && ![...v].some((ch) => ch.charCodeAt(0) <= 32 || ch.charCodeAt(0) === 92 || ch.charCodeAt(0) === 127);
  // the #hash of the link he opened rides along (a redirect keeps it on this page), never one of the login's own
  const ownFrag = /(^|&)(pick|handoff|confirm|making|reset)=/.test(location.hash.slice(1));
  const next0 = okNext(q.get("next")) ? q.get("next") : "/";
  const next = location.hash.length > 1 && !ownFrag && !next0.includes("#") ? next0 + location.hash : next0;
  const $ = (id) => document.getElementById(id);
  // a start at /leads is the EpicLeads line on this same sign-up (oauth.ts lineOfNext): the page says so before anything else
  const leads = next === "/leads" || ["/leads/", "/leads?", "/leads#"].some((p) => next.startsWith(p));
  if (leads) {
    document.title = "Start EpicLeads";
    for (const id of ["oauthTitle", "loginTitle"]) if ($(id)) $(id).textContent = "Start EpicLeads";
    if ($("oauthNote")) { $("oauthNote").textContent = "The whole sales cycle, one person at a time. Log in with your EpicTeam account, or sign up: 49 euros a month."; $("oauthNote").hidden = false; }
    document.querySelectorAll("[data-brand-name]").forEach((n) => { n.textContent = "EpicLeads"; });
  }
  // a start at /clinic is the EpicDesk Clinic line, the same way
  const clinic = next === "/clinic" || ["/clinic/", "/clinic?", "/clinic#"].some((p) => next.startsWith(p));
  if (clinic) {
    document.title = "Start EpicDesk";
    for (const id of ["oauthTitle", "loginTitle"]) if ($(id)) $(id).textContent = "Start EpicDesk";
    if ($("oauthNote")) { $("oauthNote").textContent = "A receptionist for your clinic that answers every patient. Log in with your EpicTeam account, or sign up: 150 euros a month."; $("oauthNote").hidden = false; }
    document.querySelectorAll("[data-brand-name]").forEach((n) => { n.textContent = "EpicDesk"; });
    // the clinic line wears its own mark ("D for desk"), the same one its site shows
    document.querySelectorAll(".brand img, link[rel=icon]").forEach((n) => { if (n.tagName === "IMG") n.src = "/icon-desk-192.png"; else { n.removeAttribute("type"); n.href = "/icon-desk-192.png"; } });
  }
  // the sign-up steps, told to the first-party page counter when one is set (sites().pageCounter): the step's name and
  // this site's host only, no cookie, nothing about the visitor; ?s=TEST marks a test (kept apart, never counted).
  const PC = ${JSON.stringify(sites().pageCounter)};
  const step = (k) => {
    if (!PC) return;
    let r = "";
    try { r = document.referrer ? new URL(document.referrer).hostname.replace(/^www\./, "") : ""; } catch (e) {}
    const i = new Image(1, 1);
    i.referrerPolicy = "no-referrer";
    i.src = PC + "?e=step&k=" + k + "&h=" + encodeURIComponent(location.hostname) + (q.get("s") ? "&s=" + encodeURIComponent(q.get("s").slice(0, 40)) : "") + (r && r !== location.hostname ? "&r=" + encodeURIComponent(r) : "");
  };
  step("signin_open");
  const post = async (url, body) => {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((j.error && j.error.message) || ("error " + r.status));
    return j;
  };
  if (q.get("setup")) { $("login").hidden = true; $("setup").hidden = false; }
  // Continue with Google or GitHub (only the ones set up for this site), sign-up on the customer sites.
  const OAUTH_ERRORS = {
    state: "That sign-in took too long or came from another tab. Press the button again.",
    cancelled: "The sign-in was cancelled.",
    provider_off: "That sign-in is not switched on here yet.",
    provider_refused: "The provider refused the sign-in. Try again.",
    provider_down: "The provider did not answer. Try again in a minute.",
    email_unverified: "Your account there has no confirmed email address.",
    signup_closed: "New accounts are closed right now. Leave your email on the home page and we will write.",
    signup_full: "Today's new accounts are full. Try again tomorrow.",
    signup_failed: "Your account could not be made. We have been told; try again in a few minutes.",
    no_account: "No account uses that email here.",
    no_world: "Your account has no workspace yet.",
    disabled: "This account is switched off.",
    platform_private: "The platform is managed from the private console.",
  };
  const oauthErr = q.get("oauth_error");
  if (oauthErr) { history.replaceState(null, "", "/login" + (q.get("next") ? "?next=" + encodeURIComponent(next) : "")); }
  const ICONS = {
    google: '<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>',
    github: '<svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true" fill="currentColor"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>',
    test: "",
  };
  fetch("/api/access/oauth/providers").then((r) => r.ok ? r.json() : null).then((j) => {
    if (!j || !j.providers || !j.providers.length) { if (oauthErr) $("err").textContent = OAUTH_ERRORS[oauthErr] || "Sign-in failed: " + oauthErr; return; }
    const product = (document.querySelector("[data-brand-name]") || {}).textContent || "the";
    for (const p of j.providers) {
      const a = document.createElement("a");
      a.className = "oauth";
      a.href = "/api/access/oauth/" + p.id + "/start?next=" + encodeURIComponent(next) + (q.get("s") === "TEST" ? "&s=TEST" : "");
      a.innerHTML = ICONS[p.id] || "";
      a.addEventListener("click", () => step("oauth_" + p.id));
      a.append(document.createTextNode("Continue with " + p.name));
      $("oauthButtons").append(a);
    }
    if (j.signup && !leads) {
      $("oauthTitle").textContent = "Sign in or sign up";
      $("oauthNote").textContent = "New here? Continue with Google or GitHub and your " + product + " account is made for you.";
      $("oauthNote").hidden = false;
    }
    $("loginTitle").hidden = true;
    if ($("login").hidden === false) $("oauth").hidden = false;
    if (oauthErr) $("errOauth").textContent = OAUTH_ERRORS[oauthErr] || "Sign-in failed: " + oauthErr;
  }).catch(() => {});
  // a login in several workspaces picks one; the one-time link rides in the fragment, never sent to a server.
  const pickToken = new URLSearchParams(location.hash.slice(1)).get("pick");
  if (pickToken) {
    history.replaceState(null, "", "/login");
    $("login").hidden = true; $("pick").hidden = false;
    post("/api/access/oauth/pick/peek", { token: pickToken })
      .then((j) => {
        for (const w of j.choose) { const o = document.createElement("option"); o.value = w.tenantId; o.textContent = w.tenantName; $("pickTenant").append(o); }
      })
      .catch((err) => { $("err4").textContent = err.message; });
    $("pick").onsubmit = (e) => {
      e.preventDefault();
      post("/api/access/oauth/pick", { token: pickToken, tenant: $("pickTenant").value })
        .then((j) => location.replace(j.next || "/"))
        .catch((err) => { $("err4").textContent = err.message; });
    };
  }
  // a workspace switch from the other host (the team host <-> the social host) brings a one-time link.
  // it is only read on load (who, which workspace); it signs in only when the person clicks Continue.
  // the link carries the token after "#" (never sent to a server, so no proxy log holds it); it leaves the
  // address bar and the history at once. A ?handoff= query link is not read.
  const token = new URLSearchParams(location.hash.slice(1)).get("handoff");
  if (token) {
    history.replaceState(null, "", "/login");
    const bad = (err) => { history.replaceState(null, "", "/login"); $("handoff").hidden = true; $("login").hidden = false; $("err").textContent = err.message; };
    $("login").hidden = true; $("handoff").hidden = false;
    post("/api/access/handoff/peek", { token })
      .then((j) => {
        $("hoWho").textContent = "This link signs you in as " + j.email + " into the workspace " + j.tenantName + ".";
        $("hoGo").textContent = "Continue as " + j.email + " into " + j.tenantName;
        $("hoGo").hidden = false;
      })
      .catch(bad);
    $("handoff").onsubmit = (e) => {
      e.preventDefault();
      $("hoGo").disabled = true;
      post("/api/access/handoff", { token })
        .then(() => location.replace("/"))
        .catch((err) => { $("hoGo").disabled = false; bad(err); });
    };
  }
  $("setup").onsubmit = async (e) => {
    e.preventDefault();
    if ($("pw1").value !== $("pw2").value) { $("err2").textContent = "the two passwords differ"; return; }
    try {
      const j = await post("/api/access/setup", { token: q.get("setup"), password: $("pw1").value });
      history.replaceState(null, "", "/login");
      $("setup").hidden = true; $("login").hidden = false; $("email").value = j.email; $("password").focus();
    } catch (err) { $("err2").textContent = err.message; }
  };
  // sign-up by email (a confirm link) and password reset, on the customer sites when mail is set up.
  // The links' one-time tokens ride in the fragment (#confirm=…, #reset=…), never sent to a server by the browser.
  const show = (id) => { for (const f of ["oauth", "login", "pick", "handoff", "setup", "signup", "forgot", "reset", "confirm", "making"]) $(f).hidden = f !== id; };
  for (const a of document.querySelectorAll("a.toLogin")) a.onclick = (e) => { e.preventDefault(); history.replaceState(null, "", "/login"); location.reload(); };
  const frag = new URLSearchParams(location.hash.slice(1));
  fetch("/api/access/email/status").then((r) => r.ok ? r.json() : null).then((j) => {
    if (!j || !j.email) return;
    $("emailLinks").hidden = false;
    if (!j.signup) $("toSignup").hidden = true;
    $("toForgot").onclick = (e) => { e.preventDefault(); show("forgot"); $("fgEmail").value = $("email").value; $("fgEmail").focus(); };
    $("toSignup").onclick = (e) => { e.preventDefault(); step("signup_open"); show("signup"); $("suEmail").value = $("email").value; $("suEmail").focus(); };
    if (q.get("signup") === "email") show("signup");
  }).catch(() => {});
  $("signup").onsubmit = async (e) => {
    e.preventDefault();
    $("errSu").textContent = ""; $("suGo").disabled = true;
    try {
      const j = await post("/api/access/email/signup", { email: $("suEmail").value, name: $("suName").value, password: $("suPw").value, next, ...(q.get("s") === "TEST" ? { s: "TEST" } : {}) });
      $("okSu").textContent = "Check your inbox: we sent a confirm link to " + $("suEmail").value + ". It works once, for 60 minutes.";
      $("okSu").hidden = false; $("suPw").value = ""; step("signup_sent");
    } catch (err) { $("errSu").textContent = err.message; }
    $("suGo").disabled = false;
  };
  $("forgot").onsubmit = async (e) => {
    e.preventDefault();
    $("errFg").textContent = ""; $("fgGo").disabled = true;
    try {
      await post("/api/access/email/reset", { email: $("fgEmail").value });
      $("okFg").textContent = "If " + $("fgEmail").value + " has an account here, a reset link is on its way. It works once, for 30 minutes.";
      $("okFg").hidden = false;
    } catch (err) { $("errFg").textContent = err.message; }
    $("fgGo").disabled = false;
  };
  const confirmToken = frag.get("confirm");
  if (confirmToken) {
    history.replaceState(null, "", "/login");
    show("confirm");
    // a new workspace can take a minute or two: the server answers 202 while it is being made, and we ask again
    const ask = (n) => fetch("/api/access/email/confirm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: confirmToken }) })
      .then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (r.status === 202 || (r.status >= 502 && r.status <= 524)) {
          if (n > 30) throw new Error("this is taking too long: try the link again in a few minutes");
          $("cfNote").textContent = j.message || "Your account is being made: one more moment.";
          return ask(n + 1);
        }
        if (!r.ok) throw new Error((j.error && j.error.message) || ("error " + r.status));
        $("cfNote").textContent = "Confirmed. Opening your account…"; location.replace(okNext(j.next) ? j.next : "/");
      });
    ask(0).catch((err) => { $("cfNote").hidden = true; $("errCf").textContent = err.message; $("cfBack").hidden = false; });
  }
  // a Google or GitHub sign-up whose workspace is still being made waits here; the page asks until it is ready.
  const makingToken = frag.get("making");
  if (makingToken) {
    history.replaceState(null, "", "/login");
    show("making");
    const t0 = Date.now();
    const tick = setInterval(() => { const s = Math.round((Date.now() - t0) / 1000); $("mkTime").textContent = s < 5 ? "" : s + " seconds so far"; }, 1000);
    const ask = (n) => fetch("/api/access/oauth/making", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: makingToken }) })
      .then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (r.status === 202 || (r.status >= 502 && r.status <= 524)) {
          if (n > 60) throw new Error("this is taking longer than it should: sign in again in a few minutes, your account is kept");
          if (r.status !== 202) await new Promise((ok) => setTimeout(ok, 3000));
          return ask(n + 1);
        }
        if (!r.ok) throw new Error((j.error && j.error.message) || ("error " + r.status));
        clearInterval(tick);
        $("mkNote").textContent = "Ready. Opening your workspace…"; $("mkTime").textContent = "";
        location.replace(okNext(j.next) ? j.next : "/");
      }, () => new Promise((ok) => setTimeout(ok, 3000)).then(() => { if (n > 60) throw new Error("no connection: sign in again in a few minutes, your account is kept"); return ask(n + 1); }));
    ask(0).catch((err) => { clearInterval(tick); $("mkNote").hidden = true; $("mkTime").textContent = ""; $("errMk").textContent = err.message; $("mkBack").hidden = false; });
  }
  const resetToken = frag.get("reset");
  if (resetToken) { history.replaceState(null, "", "/login"); show("reset"); }
  $("reset").onsubmit = async (e) => {
    e.preventDefault();
    if ($("rsPw1").value !== $("rsPw2").value) { $("errRs").textContent = "the two passwords differ"; return; }
    try {
      const j = await post("/api/access/email/reset/finish", { token: resetToken, password: $("rsPw1").value });
      show("login"); $("email").value = j.email; $("err").textContent = ""; $("password").focus();
      $("loginTitle").hidden = false; $("loginTitle").textContent = "Password saved: log in";
    } catch (err) { $("errRs").textContent = err.message; }
  };
  $("login").onsubmit = async (e) => {
    e.preventDefault();
    $("err").textContent = "";
    const body = { email: $("email").value, password: $("password").value };
    if (!$("tenant").hidden) body.tenant = $("tenant").value;
    try {
      const j = await post("/api/access/login", body);
      if (j.choose) {
        $("tenant").innerHTML = "";
        for (const w of j.choose) { const o = document.createElement("option"); o.value = w.tenantId; o.textContent = w.tenantName; $("tenant").append(o); }
        $("tenant").hidden = false; $("tenantLabel").hidden = false;
        return;
      }
      location.href = next;
    } catch (err) { $("err").textContent = err.message; }
  };
</script></body></html>
`;
