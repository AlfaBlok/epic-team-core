import { api } from "@/api";
import type { ObjectiveBlueprint } from "@/api/pursuit-types";
import { ErrorBox, Loading } from "@/components/common";
import { ChatMarkdown, inline } from "@/lib/chatMarkdown";
import { useQuery } from "@/lib/data";
import { EngineShareSection } from "@/pages/EngineShare";

/** the one blueprint's live section: its heading and paragraph in the text give way to the live chart and table. */
const SHARE_HEAD = "## How much of the engine each product runs on";

/** a diagram line in the one blueprint: `![what it shows](diagrams/<name>.svg|.webp)` alone on its line. */
const DIAGRAM_LINE = /^!\[([^\]\n]*)\]\(diagrams\/([a-z0-9][a-z0-9-]{0,60}\.(?:svg|webp))\)\s*$/;
export type BlueprintPiece = { kind: "text"; text: string } | { kind: "diagram"; alt: string; name: string };

/** the text cut at its diagram lines, so each diagram draws as a picture beside the words it replaces (his vn_85fc3d71). */
export function splitDiagrams(text: string): BlueprintPiece[] {
  const out: BlueprintPiece[] = [];
  let buf: string[] = [];
  const flush = () => {
    if (buf.join("").trim()) out.push({ kind: "text", text: buf.join("\n") });
    buf = [];
  };
  for (const line of text.split("\n")) {
    const m = DIAGRAM_LINE.exec(line.trim());
    if (m) {
      flush();
      out.push({ kind: "diagram", alt: m[1], name: m[2] });
    } else buf.push(line);
  }
  flush();
  return out;
}

/** a diagram's phone twin, `<name>-phone.<ext>`, when the server says one is there. */
const phoneOf = (name: string, phones?: string[]) => (phones?.includes(name) ? name.replace(/\.(svg|webp)$/, "-phone.$1") : undefined);

/** one diagram: a wide picture opens whole in a new tab, so a phone can zoom it; its phone twin draws below 640 px. */
function Diagram({ alt, name, phones, lead }: { alt: string; name: string; phones?: string[]; lead?: boolean }) {
  const phone = phoneOf(name, phones);
  const src = `/api/blueprint/diagrams/${name}`;
  return (
    <figure className="my-1" data-testid={lead ? "blueprint-lead" : "blueprint-diagram"} {...(lead ? { id: "blueprint-tree", "data-focus": "blueprint-tree" } : {})}>
      <a href={src} target="_blank" rel="noopener">
        <picture>
          {phone && <source media="(max-width: 640px)" srcSet={`/api/blueprint/diagrams/${phone}`} />}
          <img src={src} alt={alt} loading={lead ? "eager" : "lazy"} className={lead ? "block h-auto w-full max-w-[52rem] rounded-lg border" : "block h-auto w-auto max-w-[min(100%,48rem)] rounded-lg border"} />
        </picture>
      </a>
      <figcaption className="mt-1 text-xs text-muted-foreground">{alt}</figcaption>
    </figure>
  );
}

function BlueprintText({ text, phones }: { text: string; phones?: string[] }) {
  return (
    <>
      {splitDiagrams(text).map((p, i) => (p.kind === "text" ? <ChatMarkdown key={i} text={p.text} /> : <Diagram key={i} alt={p.alt} name={p.name} phones={phones} />))}
    </>
  );
}

/**
 * the one blueprint opens on its picture (his chat 15 Dec: "why is the blueprint section in the kernel objective
 * empty?????"): its first diagram, the tree, is lifted above the words, which follow it; no diagram: the text as written.
 */
export function leadDiagram(text: string): { lead?: { alt: string; name: string }; rest: string } {
  const lines = text.split("\n");
  const i = lines.findIndex((l) => DIAGRAM_LINE.test(l.trim()));
  if (i < 0) return { rest: text };
  const m = DIAGRAM_LINE.exec(lines[i].trim())!;
  lines.splice(i, 1);
  return { lead: { alt: m[1], name: m[2] }, rest: lines.join("\n") };
}

/** the text before the live section, and after it (the heading's own paragraph dropped); no heading: all before. */
export function splitAtShare(text: string): [string, string | undefined] {
  const i = text.indexOf(`\n${SHARE_HEAD}\n`);
  if (i < 0) return [text, undefined];
  const rest = text.slice(i + SHARE_HEAD.length + 2);
  const next = rest.search(/^## /m);
  return [text.slice(0, i + 1), next < 0 ? "" : rest.slice(next)];
}

/**
 * an EpicTeam objective's Blueprint chapter, the build-out's twin of the social product's message house (his 28 Nov
 * 12:47Z words, Log/2026-11-28.md#^e-497258: "some hard truths about the project we're building ... basic blueprints, just
 * like we have a messaging pillar"). What is being built in one line, then its hard truths beside its parts.
 */
export function BlueprintTab({ id }: { id: string }) {
  const { data, error, loading } = useQuery<ObjectiveBlueprint>(() => (api.getObjectiveBlueprint ? api.getObjectiveBlueprint(id) : Promise.resolve({ path: "", present: false, truths: [], parts: [] })), [id]);
  if (error) return <ErrorBox error={error} />;
  if (loading || !data) return <Loading />;
  return <BlueprintView data={data} />;
}

export function BlueprintView({ data }: { data: ObjectiveBlueprint }) {
  // the Kernel's blueprint is the engine's, one text shown whole (his "one single line of knowledge")
  if (data.engine?.own)
    return (
      <OneBlueprint text={data.engine.text} phones={data.engine.phones} />
    );
  return (
    <div className="grid gap-6">
      <OwnBlueprint data={data} />
      {data.engine && (
        <details className="rounded-xl border bg-card p-4" data-testid="blueprint-engine">
          <summary className="cursor-pointer text-sm font-medium">How every app is built: the engine's blueprint</summary>
          <div className="mt-3 min-w-0 overflow-x-auto text-sm">
            <ChatMarkdown text={data.engine.text} />
          </div>
        </details>
      )}
    </div>
  );
}

function OneBlueprint({ text, phones }: { text: string; phones?: string[] }) {
  const { lead, rest } = leadDiagram(text);
  const [before, after] = splitAtShare(rest);
  return (
    <div className="grid gap-4" data-testid="blueprint" data-present="true" data-one="true">
      {lead && (
        <section className="min-w-0 rounded-xl border bg-card p-2 sm:p-4">
          <Diagram alt={lead.alt} name={lead.name} phones={phones} lead />
        </section>
      )}
      <section className="grid min-w-0 gap-3 overflow-x-auto rounded-xl border bg-card p-4 text-sm">
        <BlueprintText text={before} phones={phones} />
      </section>
      {after !== undefined && <EngineShareSection />}
      {after ? (
        <section className="grid min-w-0 gap-3 overflow-x-auto rounded-xl border bg-card p-4 text-sm">
          <BlueprintText text={after} phones={phones} />
        </section>
      ) : null}
    </div>
  );
}

function OwnBlueprint({ data }: { data: ObjectiveBlueprint }) {
  if (!data.present)
    return (
      <section className="grid gap-1.5 rounded-xl border border-dashed bg-card p-4" data-testid="blueprint" data-present="false">
        <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Blueprint</div>
        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">None written yet. The objective's manager writes its hard truths and its blueprint in {data.path}.</p>
      </section>
    );
  const list = (title: string, items: string[], testId: string, tone: string) => (
    <div className="grid content-start gap-2" data-testid={testId}>
      <h3 className="text-sm font-medium">{title}</h3>
      {items.length ? (
        <ul className="grid gap-2">
          {items.map((x) => (
            <li key={x} className={`border-l-2 ${tone} pl-2.5 text-sm leading-relaxed text-foreground [overflow-wrap:anywhere]`}>
              {inline(x)}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">None written yet.</p>
      )}
    </div>
  );
  return (
    <section className="grid gap-4 rounded-xl border bg-card p-4" data-testid="blueprint" data-present="true">
      {data.what && (
        <p className="text-base font-medium leading-relaxed text-foreground [overflow-wrap:anywhere]" data-testid="blueprint-what">
          {data.what}
        </p>
      )}
      <div className="grid gap-5 sm:grid-cols-2">
        {list("Hard truths", data.truths, "blueprint-truths", "border-foreground/60")}
        {list("Blueprint", data.parts, "blueprint-parts", "border-emerald-700/70")}
      </div>
    </section>
  );
}
