import { api } from "@/api";
import type { BlueprintRead, BlueprintSectionLabel, ObjectiveBlueprint } from "@/api/pursuit-types";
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
      {/* the lead picture says what it is above it, so the first screen names it in words too */}
      {lead && <figcaption className="mb-2 text-sm font-medium text-foreground">{alt}</figcaption>}
      <a href={src} target="_blank" rel="noopener">
        <picture>
          {phone && <source media="(max-width: 640px)" srcSet={`/api/blueprint/diagrams/${phone}`} />}
          <img src={src} alt={alt} loading={lead ? "eager" : "lazy"} className={lead ? "block h-auto w-full max-w-[52rem] rounded-lg border" : "block h-auto w-auto max-w-[min(100%,48rem)] rounded-lg border"} />
        </picture>
      </a>
      {!lead && <figcaption className="mt-1 text-xs text-muted-foreground">{alt}</figcaption>}
    </figure>
  );
}

/** a section heading of the one blueprint, `## <title>` alone on its line. */
const SECTION_LINE = /^## (.+?)\s*$/;
export type SectionPiece = { kind: "text"; text: string } | { kind: "heading"; title: string };

/** the text cut at its `## ` headings, so each heading can carry its label beside it. */
export function splitSections(text: string): SectionPiece[] {
  const out: SectionPiece[] = [];
  let buf: string[] = [];
  let fence = false;
  const flush = () => {
    if (buf.join("").trim()) out.push({ kind: "text", text: buf.join("\n") });
    buf = [];
  };
  for (const line of text.split("\n")) {
    if (/^\s*```/.test(line)) fence = !fence;
    const m = fence ? null : SECTION_LINE.exec(line);
    if (m) {
      flush();
      out.push({ kind: "heading", title: m[1] });
    } else buf.push(line);
  }
  flush();
  return out;
}

const LABEL_TONE: Record<BlueprintSectionLabel["label"], string> = {
  live: "border-emerald-700/40 bg-emerald-600/10 text-emerald-800 dark:text-emerald-300",
  "in progress": "border-amber-600/40 bg-amber-500/10 text-amber-800 dark:text-amber-300",
  planned: "border-border bg-muted text-muted-foreground",
};
const LABEL_WORD: Record<BlueprintSectionLabel["label"], string> = { live: "Live", "in progress": "In progress", planned: "Planned" };

function LabelPill({ label }: { label: BlueprintSectionLabel }) {
  return (
    <span className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-xs font-medium ${LABEL_TONE[label.label]}`} data-testid="blueprint-label" title={label.why}>
      {LABEL_WORD[label.label]}
    </span>
  );
}

/**
 * one section's heading with its label (his ask 15 Dec: "can we mark ... its section with a label that says
 * whether this is live, this is pl[anned]"): live, in progress or planned, and under it the numbers it was read from.
 */
function SectionHeading({ title, label }: { title: string; label?: BlueprintSectionLabel }) {
  return (
    <div className="mt-2 grid gap-1" data-testid="blueprint-section" data-label={label?.label ?? "none"}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <p role="heading" aria-level={3} className="text-lg font-semibold">
          {inline(title)}
        </p>
        {label && <LabelPill label={label} />}
      </div>
      {label && <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{label.why}</p>}
    </div>
  );
}

function BlueprintText({ text, phones, labels }: { text: string; phones?: string[]; labels?: BlueprintSectionLabel[] }) {
  const byHead = new Map((labels ?? []).map((l) => [l.heading, l]));
  return (
    <>
      {splitDiagrams(text).map((p, i) =>
        p.kind === "diagram" ? (
          <Diagram key={i} alt={p.alt} name={p.name} phones={phones} />
        ) : labels?.length ? (
          splitSections(p.text).map((q, j) => (q.kind === "heading" ? <SectionHeading key={`${i}-${j}`} title={q.title} label={byHead.get(q.title)} /> : <ChatMarkdown key={`${i}-${j}`} text={q.text} />))
        ) : (
          <ChatMarkdown key={i} text={p.text} />
        ),
      )}
    </>
  );
}

/** the answer first: are we delivering the blueprint, or did we deviate, and where. */
function BlueprintReadBox({ read }: { read: BlueprintRead }) {
  return (
    <section className="grid min-w-0 gap-2 rounded-xl border bg-card p-4" data-testid="blueprint-read">
      <p className="text-base font-medium leading-relaxed [overflow-wrap:anywhere]">{read.line}.</p>
      {read.deviations.length > 0 && (
        <ul className="grid gap-1.5 text-sm">
          {read.deviations.map((d) => (
            <li key={d.gap} className="border-l-2 border-amber-600/60 pl-2.5 [overflow-wrap:anywhere]">
              {d.claim}
              <span className="text-muted-foreground">
                {d.section ? ` · in ${d.section}` : ""} · {d.verdict === "ask" ? "waits on your answer" : d.verdict === "none" ? "no plan yet" : "waits on your call"}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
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
      <OneBlueprint text={data.engine.text} phones={data.engine.phones} labels={data.engine.sections} read={data.engine.read} />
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

function OneBlueprint({ text, phones, labels, read }: { text: string; phones?: string[]; labels?: BlueprintSectionLabel[]; read?: BlueprintRead }) {
  const { lead, rest } = leadDiagram(text);
  const [before, after] = splitAtShare(rest);
  const share = labels?.find((l) => SHARE_HEAD === `## ${l.heading}`);
  return (
    <div className="grid gap-4" data-testid="blueprint" data-present="true" data-one="true">
      {read && <BlueprintReadBox read={read} />}
      {lead && (
        <section className="min-w-0 rounded-xl border bg-card p-2 sm:p-4">
          <Diagram alt={lead.alt} name={lead.name} phones={phones} lead />
        </section>
      )}
      <section className="grid min-w-0 gap-3 overflow-x-auto rounded-xl border bg-card p-4 text-sm">
        <BlueprintText text={before} phones={phones} labels={labels} />
      </section>
      {after !== undefined && <EngineShareSection label={share && <LabelPill label={share} />} />}
      {after ? (
        <section className="grid min-w-0 gap-3 overflow-x-auto rounded-xl border bg-card p-4 text-sm">
          <BlueprintText text={after} phones={phones} labels={labels} />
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
