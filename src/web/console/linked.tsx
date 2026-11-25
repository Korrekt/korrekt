import type { PaneFailure } from "../panes";

/**
 * One reference a record's text made, as the API answers it (0071).
 *
 * `title`, `kind` and `state` are resolved only inside this repository. Another
 * repository's record was never read here, so the pane draws the name the author wrote and
 * claims nothing more.
 */
export interface LinkedRecord {
  repository: string;
  number: number;
  kind?: "issue" | "pull" | null;
  title?: string | null;
  state?: string | null;
}

/**
 * The `Linked` fact row (0071): references recorded when a body or comment was written.
 *
 * It is not a scan, so an empty row means "nothing was written", which is why the row is
 * absent rather than saying "none": there is no read to fail and nothing to report.
 */
export function LinkedFact(props: {
  /** This repository's key, to tell its own numbers from another repository's. */
  repo: string;
  /** This console's base path, so a same-repository reference opens its own console. */
  base: string;
  links?: LinkedRecord[];
  failure?: PaneFailure;
}) {
  if (props.failure) {
    return (
      <div class="con__fact">
        <dt>Linked</dt>
        <dd class="muted">The references could not be read: {props.failure.message}</dd>
      </div>
    );
  }
  const links = props.links ?? [];
  if (links.length === 0) return null;

  return (
    <div class="con__fact">
      <dt>Linked</dt>
      <dd class="stack stack--tight">
        {links.map((link) => {
          const here = link.repository === props.repo;
          return (
            <div class="cluster" style="gap: var(--s2); min-width: 0">
              {here ? (
                <a
                  class="mono"
                  href={`${props.base}/${link.kind === "pull" ? "pulls" : "issues"}?selected=${
                    link.number
                  }`}
                >
                  #{link.number}
                </a>
              ) : (
                <span class="mono">
                  {link.repository}#{link.number}
                </span>
              )}
              {link.title ? (
                <span
                  class="muted"
                  style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
                >
                  {link.title}
                </span>
              ) : null}
              {link.state && link.state !== "open" ? (
                <span class="muted">· {link.state}</span>
              ) : null}
            </div>
          );
        })}
      </dd>
    </div>
  );
}
