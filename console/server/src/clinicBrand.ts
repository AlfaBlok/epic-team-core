/**
 * The clinic product's brand for the English demo pages the console serves: the invite page and the invited call page at
 * /clinics/demo wear the same look as the product's static landing page /clinics/ ("very serious and polished, not
 * cartoonish").
 * Same tokens, Source Serif 4 for headlines and Hanken Grotesk for text, deep sage on paper, flat surfaces, colour only on the
 * action. The fonts and photographs come from the landing page's own files (/clinics/fonts, /clinics/img), which the same
 * host serves; anywhere else the page falls back to the system serif and sans.
 */
import { clinicFonts } from "./clinicDirect.js";

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

/** the landing page's mark, inline (dark on paper, light on the ink footer). */
const MARK = (bg: string, fg: string, dot: string, size: number) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="15" fill="${bg}"/><g fill="${fg}"><rect x="18" y="15" width="7" height="34" rx="3.5"/><rect x="18" y="15" width="27" height="7" rx="3.5"/><rect x="18" y="28.5" width="17" height="7" rx="3.5"/><rect x="18" y="42" width="27" height="7" rx="3.5"/></g><circle cx="43.5" cy="32" r="3.5" fill="${dot}"/></svg>`;

export const BRAND_CSS = `@font-face{font-family:"Source Serif 4";src:url(/clinics/fonts/source-serif-4.woff2) format("woff2");font-weight:200 900;font-display:swap}
@font-face{font-family:"Hanken Grotesk";src:url(/clinics/fonts/hanken-grotesk.woff2) format("woff2");font-weight:100 900;font-display:swap}
:root{--paper:#FAFAF7;--paper-2:#EFF3F0;--paper-3:#DCE5DF;--ink:#13282B;--ink-2:#1E4A47;--muted:#56635F;--rule:#D3DCD7;--accent:#1E4A47;--accent-hover:#163936;--accent-ink:#FAFAF7;--signal:#9CC3B4;
--serif:"Source Serif 4",ui-serif,Georgia,serif;--sans:"Hanken Grotesk",ui-sans-serif,system-ui,sans-serif;--radius:6px;--gutter:64px;--gap:32px;--band:120px;
--display:clamp(2.5rem,4vw + 1rem,4.25rem);--section:clamp(1.875rem,2.2vw + 1rem,3rem);--lead:clamp(1.125rem,0.35vw + 1rem,1.375rem)}
*,*::before,*::after{box-sizing:border-box}
html,body{overflow-x:clip}
body{margin:0;background:var(--paper);color:var(--ink);font:1.0625rem/1.55 var(--sans);-webkit-font-smoothing:antialiased}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
a{color:inherit;text-underline-offset:.16em}
h1,h2,h3,p{margin:0}
h1,h2{font-family:var(--serif);font-weight:450;letter-spacing:-0.02em;line-height:1.08;text-wrap:balance}
h1{font-size:var(--display);max-width:14ch}
h2{font-size:var(--section);max-width:18ch}
h3{font-family:var(--sans);font-weight:600;font-size:1.25rem;line-height:1.3}
img{max-width:100%;height:auto;display:block}
button,input{font:inherit}
[hidden]{display:none!important}
.container{width:100%;max-width:1240px;margin-inline:auto;padding-inline:var(--gutter)}
.lead{margin-top:24px;font-size:var(--lead);line-height:1.45;color:var(--muted);max-width:40ch}
.small{font-size:.875rem;color:var(--muted)}
.nav{border-bottom:1px solid var(--rule)}
.nav-in{display:flex;align-items:center;gap:40px;min-height:72px}
.wordmark{display:inline-flex;align-items:center;gap:12px;text-decoration:none;font-weight:600;font-size:1.125rem;letter-spacing:-0.01em;color:var(--ink)}
.nav-links{display:flex;gap:24px;margin-left:auto}
.nav-links a{text-decoration:none;color:var(--muted);font-size:.875rem}
.nav-links a:hover{color:var(--ink)}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:52px;padding:0 28px;border:0;border-radius:var(--radius);background:var(--accent);color:var(--accent-ink);font-weight:600;font-size:1rem;text-decoration:none;cursor:pointer;transition:background-color 120ms}
.btn:hover{background:var(--accent-hover)}
.btn[disabled]{opacity:.55;cursor:default}
.btn-quiet{background:transparent;color:var(--ink);border:1px solid var(--ink)}
.btn-quiet:hover{background:var(--paper-2)}
.hero{padding-block:64px 96px}
.split{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,7fr);gap:64px;align-items:start}
.photo{margin:0;border-radius:var(--radius);overflow:hidden;background:var(--paper-2)}
.photo img{width:100%;aspect-ratio:4/3.4;object-fit:cover;object-position:62% 50%;filter:saturate(.85) contrast(.94)}
.band{padding-block:var(--band);border-top:1px solid var(--rule)}
.band.mist{background:var(--paper-2);border-top:0}
.steps{list-style:none;padding:0;margin:48px 0 0;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:var(--gap)}
.steps li{border-top:2px solid var(--ink-2);padding-top:20px}
.steps .n{display:block;font-family:var(--serif);font-size:1.75rem;line-height:1;color:var(--ink-2);margin-bottom:12px}
.steps p{margin-top:6px;color:var(--muted)}
.rows{list-style:none;padding:0;margin:24px 0 0}
.rows li{display:flex;justify-content:space-between;gap:16px;padding-block:12px;border-top:1px solid var(--rule)}
.rows li:last-child{border-bottom:1px solid var(--rule)}
.rows li span:last-child{text-align:right;color:var(--muted)}
.foot{background:var(--ink);color:var(--paper-3);padding-block:64px;font-size:.875rem}
.foot-in{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:24px}
.foot .wordmark{color:var(--paper);margin-bottom:12px}
.foot a{color:var(--paper)}
.foot p+p{margin-top:8px}
.foot .small{color:var(--signal)}
@media (max-width:60rem){:root{--gutter:24px;--band:88px}.split,.foot-in{grid-template-columns:minmax(0,1fr);gap:40px}}
@media (max-width:40rem){:root{--gutter:16px;--band:64px;--gap:16px}.nav-links{display:none}.nav-in{justify-content:space-between}.wordmark{font-size:1rem}.hero{padding-block:40px 64px}.steps{grid-template-columns:minmax(0,1fr)}}
@media (prefers-reduced-motion:reduce){*{transition-duration:.01ms!important}}
`;

/** the head every branded page shares: the landing page's favicons and fonts, then the page's own CSS. */
export function brandHead(title: string, css = ""): string {
  // the fonts from the clinic address when set (clinicDirect.ts), so a page on the public site loads none there
  return clinicFonts(`<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex"><title>${esc(title)}</title>
<link rel="icon" type="image/png" sizes="32x32" href="/clinics/favicon-32.png"><link rel="apple-touch-icon" href="/clinics/favicon-180.png">
<link rel="preload" href="/clinics/fonts/source-serif-4.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/clinics/fonts/hanken-grotesk.woff2" as="font" type="font/woff2" crossorigin>
<style>
${BRAND_CSS}${css}</style>`);
}

/** the landing page's top bar: the wordmark home, the two sections a clinic looks for. */
export function brandNav(company: string): string {
  return `<header class="nav"><div class="container nav-in">
<a class="wordmark" href="/clinics/" aria-label="${esc(company)}, home">${MARK("#1E4A47", "#FAFAF7", "#9CC3B4", 32)}<span>${esc(company)}</span></a>
<nav class="nav-links" aria-label="Sections"><a href="/clinics/#day">How it works</a><a href="/clinics/#price">Price</a></nav>
</div></header>`;
}

/** the landing page's footer: who runs it (`legal`, from the clinic's config) and where to write; `note` is the fine print. */
export function brandFoot(o: { company?: string; contact?: string; legal?: string; note?: string } = {}): string {
  const company = o.company ?? "";
  return `<footer class="foot"><div class="container foot-in">
<div><a class="wordmark" href="/clinics/">${MARK("#FAFAF7", "#1E4A47", "#5E9483", 28)}<span>${esc(company)}</span></a>
${o.contact ? `<p>Write to us at <a href="mailto:${esc(o.contact)}">${esc(o.contact)}</a>.</p>` : ""}</div>
<div>${o.legal ? `<p>${esc(o.legal)}</p>` : ""}
${o.note ? `<p class="small">${esc(o.note)}</p>` : ""}</div>
</div></footer>`;
}
