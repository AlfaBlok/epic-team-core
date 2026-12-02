/**
 * The tools the voice wrote as words instead of calling them (his call_e3dcf74d, 2 Dec: the House manager said
 * "<relay_to_desk> <desk>team</desk> <words>…</words> </relay_to_desk> </｜DSML｜ calls>", "<switch_to\"> <to>desk</to>
 * </switch_to>" and "<end_call>" aloud and nothing went). Only names of this call's own tools count; each child tag is an
 * argument. The voice-switch tags (<Marcus>…</Marcus>, capitalised) are never a tool.
 */
export function spokenToolCalls(text: string, names: Iterable<string>): { name: string; args: Record<string, string> }[] {
  const known = new Set(names);
  const out: { name: string; args: Record<string, string> }[] = [];
  const open = /<\s*([a-z][a-z0-9]*(?:_[a-z0-9]+)+)[^>]*>/g;
  for (let m: RegExpExecArray | null; (m = open.exec(text)); ) {
    const name = m[1];
    if (!known.has(name)) continue;
    const close = text.indexOf(`</${name}>`, m.index + m[0].length);
    const body = text.slice(m.index + m[0].length, close < 0 ? undefined : close);
    const args: Record<string, string> = {};
    for (const a of body.matchAll(/<\s*([a-z_]+)\s*>([\s\S]*?)<\/\s*\1\s*>/g)) if (!a[1].startsWith("system__")) args[a[1]] = a[2].trim();
    out.push({ name, args });
    if (close >= 0) open.lastIndex = close + name.length + 3;
  }
  return out;
}
/** the words he should see on his screen: the voice's line without tool markup (the tool itself runs, spokenToolCalls). */
export const withoutToolMarkup = (t: string) =>
  t
    .replace(/<\s*([a-z][a-z0-9]*(?:_[a-z0-9]+)+)[^>]*>[\s\S]*?(?:<\/\s*\1\s*>|$)/g, "")
    .replace(/<\/?\s*[｜|]?\s*DSML[^>]*>/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
