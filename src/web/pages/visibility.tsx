import { VISIBILITIES, VISIBILITY_LABELS, isVisibility } from "../../store/types";
import { Icon } from "../icons";
import type { Visibility } from "../../store/types";
import type { IconName } from "../icons";

export interface RepoSummary {
  full_name: string;
  name: string;
  description?: string | null;
  /** The ladder (0073); `private` is kept for an answer that predates it. */
  visibility?: string | null;
  private?: boolean;
  default_branch?: string;
  updated_at?: string;
  pushed_at?: string;
  archived?: boolean;
  clone_url?: string;
  created_at?: string;
  stargazers_count?: number;
  /**
   * The people watching. `watchers_count` is GitHub's legacy alias of the star count, so
   * the Watch button must read this one or it prints the same number twice.
   */
  subscribers_count?: number;
  homepage?: string | null;
  topics?: string[];
  viewer_starred?: boolean;
  viewer_watching?: boolean;
  /** The icon's content hash (0108); absent means the repository has none. */
  avatar?: string;
  permissions?: { admin?: boolean; push?: boolean; pull?: boolean };
}

/** What each rung promises, in the words the chooser shows. */
export const VISIBILITY_HINTS: Record<Visibility, string> = {
  public: "Anyone on this host, signed in or not.",
  internal: "Anyone signed in to this instance.",
  organisation: "Members of the owning group.",
  private: "Only the people it is granted to.",
};

const VISIBILITY_ICONS: Record<Visibility, IconName> = {
  public: "globe",
  internal: "people",
  organisation: "org",
  private: "lock",
};

/**
 * A page can be handed the ladder, the legacy boolean, or both (0073): the API answers
 * both, a projection row may answer one. Deciding here keeps every surface agreeing.
 */
export function visibilityNamed(record: {
  visibility?: string | null;
  private?: boolean;
}): Visibility {
  if (isVisibility(record.visibility)) return record.visibility;
  return record.private ? "organisation" : "public";
}

/**
 * One pill for the ladder, so a repository names the same state the same way everywhere.
 * The word is the answer; the icon and the wash only help scanning.
 */
export function VisibilityPill(props: { visibility?: string | null; private?: boolean }) {
  const visibility = visibilityNamed(props);
  return (
    <span class={`pill pill--${visibility}`}>
      <Icon name={VISIBILITY_ICONS[visibility]} size={13} />
      {VISIBILITY_LABELS[visibility]}
    </span>
  );
}

/** The four rungs as radios, for the create form and the settings page. */
export function VisibilityField(props: { value: Visibility }) {
  return (
    <div class="field">
      <span class="field__label">Visibility</span>
      {VISIBILITIES.map((visibility) => (
        <label class="check-row">
          <input
            type="radio"
            name="visibility"
            value={visibility}
            checked={props.value === visibility}
          />
          <span>
            <b>{VISIBILITY_LABELS[visibility]}</b> — {VISIBILITY_HINTS[visibility]}
          </span>
        </label>
      ))}
    </div>
  );
}
