import { repoSettingsItems } from "./approval-rules";
import { Avatar } from "./labels";
import { SettingsCard, SettingsLayout } from "./page-layout";

/**
 * The outside-contributions switch (0051, 0052). Turning it off stops new proposal
 * branches and leaves the existing ones alone, which is why the copy says so.
 */
/** One person's role on this repository (0077). */
export interface CollaboratorRow {
  login: string;
  role: "read" | "write" | "admin";
}

/**
 * Who this repository reaches besides its owning group.
 *
 * The grants are the API's (0077); this page is the one place a person adds or removes
 * one without a terminal. It says what removal does not do — the list is additive, so the
 * group and team grants stay — because "removed from collaborators" reading as "lost all
 * access" would be the wrong assumption.
 */
export function RepoSettingsAccessPage(props: {
  repo: { full_name: string };
  owner: string;
  collaborators: CollaboratorRow[];
  saved?: string;
  error?: string;
}) {
  const base = `/${props.repo.full_name}`;
  const roles: Record<CollaboratorRow["role"], string> = {
    read: "Read",
    write: "Write",
    admin: "Admin",
  };
  return (
    <SettingsLayout
      title="Settings"
      description="Who may read and write this repository, beyond the group that owns it."
      active="access"
      items={repoSettingsItems(base)}
    >
      <SettingsCard title="Collaborators">
        <p class="muted">
          A collaborator is one person with a role on this repository. The owning group and any team
          granted access keep theirs: a grant here adds to them and never takes away, so removing
          one leaves whatever a group or team gives the person.
        </p>
        {props.saved ? (
          <p class="notice notice--brand" role="status">
            {props.saved}
          </p>
        ) : null}
        {props.error ? (
          <p class="notice notice--fail" role="alert">
            {props.error}
          </p>
        ) : null}
        {props.collaborators.length === 0 ? (
          <p class="muted">No collaborators. The {props.owner} group owns this repository.</p>
        ) : (
          <ul class="list">
            {props.collaborators.map((row) => (
              <li class="list__row">
                <div class="list__main">
                  <div class="list__title">
                    <a href={`/users/${row.login}`} class="person">
                      <Avatar login={row.login} size={20} />
                      {row.login}
                    </a>
                  </div>
                  <div class="list__meta">{roles[row.role]}</div>
                </div>
                <div class="list__end">
                  <form method="post" action={`${base}/settings/access/remove`}>
                    <input type="hidden" name="login" value={row.login} />
                    <button class="btn btn--sm btn--quiet" type="submit">
                      Remove
                    </button>
                  </form>
                </div>
              </li>
            ))}
          </ul>
        )}

        <form method="post" action={`${base}/settings/access`} class="form">
          <div class="field-row">
            <label class="field">
              <span class="field__label">Login</span>
              <input class="input" name="login" required placeholder="octocat" />
            </label>
            <label class="field">
              <span class="field__label">Role</span>
              <select class="select" name="role">
                <option value="read">Read</option>
                <option value="write" selected>
                  Write
                </option>
                <option value="admin">Admin</option>
              </select>
            </label>
          </div>
          <div class="form__actions">
            <button class="btn btn--primary" type="submit">
              Add collaborator
            </button>
          </div>
          <p class="field__hint">
            Write may push and merge; admin may also change settings and hand out access.
          </p>
        </form>
      </SettingsCard>
    </SettingsLayout>
  );
}
