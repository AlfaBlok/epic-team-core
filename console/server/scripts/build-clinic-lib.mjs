// the browser voice library a clinic page loads, built into the release so the clinic address serves it
// (clinicDirect.ts voiceLib, /clinics/lib/<file>) and no public CDN sees a caller's address:
//   elevenlabs-client-<version>.js         @elevenlabs/client as one ES module (its dependencies inside)
//   libsamplerate-<version>.worklet.js     the resampler worklet it would otherwise fetch from cdn.jsdelivr.net
// Both packages are pinned devDependencies of this server (a test keeps the pins equal to clinicDirect.ts).
// Usage (build-release.sh, from core/console/server after npm ci): node scripts/build-clinic-lib.mjs dist/clinic-lib
import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";

const out = path.resolve(process.argv[2] || "dist/clinic-lib");
const nodeModules = (pkg) => path.join(process.cwd(), "node_modules", pkg);
const version = (pkg) => JSON.parse(fs.readFileSync(path.join(nodeModules(pkg), "package.json"), "utf8")).version;

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const client = `elevenlabs-client-${version("@elevenlabs/client")}.js`;
await build({
  stdin: { contents: 'export * from "@elevenlabs/client";', resolveDir: process.cwd() },
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2020",
  minify: true,
  legalComments: "eof",
  outfile: path.join(out, client),
  logLevel: "warning",
});
const worklet = `libsamplerate-${version("@alexanderolsen/libsamplerate-js")}.worklet.js`;
fs.copyFileSync(path.join(nodeModules("@alexanderolsen/libsamplerate-js"), "dist", "libsamplerate.worklet.js"), path.join(out, worklet));
for (const f of [client, worklet]) {
  const s = fs.readFileSync(path.join(out, f), "utf8");
  if (s.length < 10_000) throw new Error(`${f}: too small`);
  // the client's only CDN address is the resampler default, which the page overrides (libsampleratePath)
  if (f === worklet && /cdn\.jsdelivr\.net/.test(s)) throw new Error(`${f}: names a public CDN`);
}
console.log(`clinic-lib: ${client}, ${worklet} in ${out}`);
