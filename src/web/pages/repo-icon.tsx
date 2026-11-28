import { Icon } from "../icons";
import { SettingsCard } from "./page-layout";
import { RepoAvatar } from "./repo-avatar";

/**
 * The repository's icon, where it is chosen (0108).
 *
 * Upload and Remove are separate forms because they are separate decisions: one replaces
 * the image, the other returns the repository to the mark it had before it had one.
 */
export function RepoIconCard(props: {
  repo: string;
  avatar?: string;
  status?: "saved" | "removed";
}) {
  const base = `/${props.repo}/settings/icon`;
  return (
    <SettingsCard title="Repository icon">
      {props.status ? (
        <p class="muted">
          {props.status === "saved" ? "The icon was saved." : "The icon was removed."}
        </p>
      ) : null}
      <div class="cluster">
        {/* The glyph and an uploaded image occupy one box, so the form beside it does not
            move when one replaces the other. */}
        <span class="repo-icon">
          {props.avatar ? (
            <RepoAvatar repo={props.repo} version={props.avatar} size={56} />
          ) : (
            <Icon name="repo" size={32} />
          )}
        </span>
        <form method="post" action={base} enctype="multipart/form-data" class="form">
          <label class="field">
            <span class="field__label">Image</span>
            <input class="input" type="file" name="avatar" accept="image/*" required />
            <span class="field__hint">
              A square picture up to 1 MiB. Stored as a 256×256 JPEG, beside the people's avatars.
            </span>
          </label>
          <div class="form__actions">
            <button class="btn btn--primary" type="submit">
              {props.avatar ? "Replace icon" : "Upload icon"}
            </button>
          </div>
        </form>
      </div>
      {props.avatar ? (
        <form method="post" action={`${base}/delete`}>
          <button class="btn btn--quiet btn--sm" type="submit">
            Remove icon
          </button>
        </form>
      ) : null}
    </SettingsCard>
  );
}
