import type { PaneFailure } from "../panes";

/**
 * One reference a record's text made, as the API answers it (0071).
 *
 * `title`, `kind` and `state` are resolved only inside this repository. Another
 * repository's record was never read here: the endpoint still answers the row, but the
 * pane does not draw it (0090).
 */
export interface LinkedRecord {
  repository: string;
  number: number;
  kind?: "issue" | "pull" | null;
  title?: string | null;
  state?: string | null;
}

/**
 * The `Linked` fact row (0071, 0090): references recorded when a body or comment was
 * written, drawn only when this repository can resolve them.
 *
 * It is not a scan, so the row is absent rather than saying "none". An absent row means
 * there is nothing here to open, not that the text made no references: a cross-repository
 * reference is recorded and answered, but never drawn.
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
  const links = (props.links ?? []).filter(
    (link): link is LinkedRecord & { kind: "issue" | "pull" } =>
      link.repository === props.repo && Boolean(link.kind),
  );
  if (links.length === 0) return null;

  return (
    <div class="con__fact">
      <dt>Linked</dt>
      <dd class="stack stack--tight">
        {links.map((link) => (
          <div class="cluster" style="gap: var(--s2); min-width: 0">
            <a
              class="mono"
              href={`${props.base}/${link.kind === "pull" ? "pulls" : "issues"}?selected=${
                link.number
              }`}
            >
              #{link.number}
            </a>
            {link.title ? (
              <span
                class="muted"
                style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
              >
                {link.title}
              </span>
            ) : null}
            {link.state && link.state !== "open" ? <span class="muted">· {link.state}</span> : null}
          </div>
        ))}
      </dd>
    </div>
  );
}
