import { Link } from "react-router-dom";

/**
 * Where a page hangs in the navigation, at its top. The owner's voice note vn_4bfde672 (1 Dec): "how do I
 * navigate to it? ... in the navigation, I need to know where is it hanging from. This should be kind of always the case
 * ... for anything that we create, it should have a navigation to it." The menu's path to the page (Menu › Tools › page),
 * then the objective it serves, which links to it too.
 */
export type TrailStep = { label: string; to?: string };

export function PageTrail({ steps, objective }: { steps: TrailStep[]; objective?: { id: string; name: string; to: string } }) {
  return (
    <nav aria-label="Where this page hangs" className="grid gap-0.5 text-xs text-muted-foreground" data-testid="page-trail">
      <ol className="flex min-w-0 flex-wrap items-center gap-x-1.5">
        {steps.map((s, i) => (
          <li key={`${s.label}-${i}`} className="flex items-center gap-x-1.5">
            {i > 0 && <span aria-hidden>›</span>}
            {s.to ? (
              <Link to={s.to} className="underline-offset-4 hover:text-foreground hover:underline">
                {s.label}
              </Link>
            ) : (
              <span className={i === steps.length - 1 ? "text-foreground" : undefined} aria-current={i === steps.length - 1 ? "page" : undefined}>
                {s.label}
              </span>
            )}
          </li>
        ))}
      </ol>
      {objective && (
        <div data-testid="page-trail-objective">
          Also under the objective{" "}
          <Link to={objective.to} className="text-foreground underline underline-offset-4">
            {objective.name}
          </Link>
        </div>
      )}
    </nav>
  );
}
