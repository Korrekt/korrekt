import { Icon } from "../icons";
import { CompactTime, Empty } from "../pages";
import { PaneState, type PaneFailure } from "../panes";
import { pullHref } from "./pull-href";
import { stateGlyph } from "./state";
import type { PullRow } from "./pull";

/** One row per pull: state, number, title, and the draft marker in the meta cell. */
export function PullList(props: {
  base: string;
  state: string;
  pulls: PullRow[];
  visible: PullRow[];
  selected: PullRow | null;
  recordsFailure?: PaneFailure;
  href: string;
}) {
  const base = props.base;
  const selected = props.selected;
  const visible = props.visible;
  return props.recordsFailure ? (
    <PaneState
      what="The records could not be read."
      failure={props.recordsFailure}
      retry={props.href}
    />
  ) : props.pulls.length === 0 ? (
    <Empty>No pull requests match this view.</Empty>
  ) : (
    visible.map((pull) => {
      const active = selected?.number === pull.number;
      const glyph = stateGlyph(pull.state);
      return (
        <a
          class="crow"
          href={`${base}/pulls${pullHref(props.state, pull.number)}`}
          aria-current={active ? "true" : undefined}
        >
          <span class={glyph.class} aria-label={pull.draft ? "Draft" : glyph.label}>
            <Icon name={glyph.name} size={18} />
          </span>
          <span class="num">#{pull.number}</span>
          <span class="crow-title">{pull.title}</span>
          {/* This list is drawn in the thread layout, whose row has no separate
          slot for a tag, so the draft marker rides in the meta cell. */}
          <span class="crow-meta">
            {/* The draft marker is the row's own state, so it stays outside the
            byline and survives the narrow layout; the author and age do not. */}
            {pull.draft ? <span class="pill pill--draft">Draft</span> : null}
            <span class="crow-byline">
              {pull.user?.login ?? "unknown"}
              {" · "}
              <CompactTime value={pull.updated_at} />
            </span>
          </span>
        </a>
      );
    })
  );
}
