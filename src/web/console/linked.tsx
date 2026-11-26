import type { PaneFailure } from "../panes";
import { statePill, stateWord } from "./state";

/**
 * One reference a record's text made, as the API answers it (0071).
 *
 * `title`, `kind` and `state` are resolved only for a record the viewer may read. The
 * endpoint omits a reference to a repository the viewer cannot read (0090), so every
 * answered row is drawable.
 */
export interface LinkedRecord {
  repository: string;
  number: number;
  kind?: "issue" | "pull" | null;
  title?: string | null;
  state?: string | null;
  /** A linked pull that is still a draft; its state pill says Draft, not Open (0090). */
  draft?: boolean | null;
}

/**
 * The `Linked` fact row (0071, 0090): references recorded when a body or comment was
 * written, drawn when the viewer may read the target.
 *
 * The state is the same pill the record header uses, shown for open as well as closed:
 * the colour is the fact, and a reader should not have to infer "open" from a missing
 * word. It is not a scan, so the row is absent rather than saying "none". An absent row
 * means there is nothing here to open, not that the text made no references: an
 * inaccessible reference is not answered, and one whose record is gone is dropped.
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
    (link): link is LinkedRecord & { kind: "issue" | "pull"; state: string } =>
      Boolean(link.kind) && Boolean(link.state),
  );
  if (links.length === 0) return null;

  const hrefOf = (link: LinkedRecord & { kind: "issue" | "pull" }): string => {
    const route = link.kind === "pull" ? "pulls" : "issues";
    return link.repository === props.repo
      ? `${props.base}/${route}?selected=${link.number}`
      : `/${link.repository}/${route}?selected=${link.number}`;
  };

  return (
    <div class="con__fact">
      <dt>Linked</dt>
      <dd class="stack stack--tight">
        {links.map((link) => (
          <div class="cluster" style="gap: var(--s2); min-width: 0">
            <a class="mono" href={hrefOf(link)}>
              {link.repository === props.repo
                ? `#${link.number}`
                : `${link.repository}#${link.number}`}
            </a>
            <span class={statePill(link.state, link.draft ?? false)}>
              {stateWord(link.state, link.draft ?? false)}
            </span>
            {link.title ? (
              <span
                class="muted"
                style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
              >
                {link.title}
              </span>
            ) : null}
          </div>
        ))}
      </dd>
    </div>
  );
}
