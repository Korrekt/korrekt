import { Avatar } from "./labels";
import { SettingsCard, SettingsLayout } from "./page-layout";
import { GroupWebhooks } from "./group-webhooks";
import { RelativeTime } from "./time";
import type { GroupSummary } from "./groups";

export interface GroupMembership {
  source: "idp" | "korrekt";
  members: string[];
  admins: string[];
}

export interface GroupHookSummary {
  id: string;
  url: string;
  events: string[];
  active: boolean;
  lastStatus?: number;
}

export interface GroupDeliverySummary {
  hookId: string;
  event: string;
  ok: boolean;
  status: number;
  at: number;
  error?: string;
}

export function GroupSettingsPage(props: {
  group: GroupSummary;
  canAdmin: boolean;
  membership: GroupMembership;
  webhooks?: GroupHookSummary[];
  deliveries?: GroupDeliverySummary[];
}) {
  const korrekt = props.membership.source === "korrekt";
  const roster = [...new Set([...props.membership.members, ...props.membership.admins])].sort();
  return (
    <SettingsLayout
      title={`${props.group.name || props.group.login} · Settings`}
      description="Name and description are presentation. Membership is either the identity provider's list or this group's own roster — the switch below says which."
      active="general"
      items={[
        { key: "general", label: "General", href: `/groups/${props.group.login}/settings` },
        { key: "teams", label: "Teams", href: `/groups/${props.group.login}/teams` },
        ...(props.canAdmin
          ? [
              {
                key: "webhooks",
                label: "Webhooks",
                href: `/groups/${props.group.login}/settings#webhooks`,
              },
            ]
          : []),
        ...(props.canAdmin
          ? [
              {
                key: "audit",
                label: "Audit log",
                href: `/groups/${props.group.login}/audit`,
              },
            ]
          : []),
      ]}
    >
      <SettingsCard title="Group profile">
        <form method="post" action={`/groups/${props.group.login}/settings`} class="form">
          <label class="field">
            <span class="field__label">Display name</span>
            <input class="input" name="name" value={props.group.name} disabled={!props.canAdmin} />
          </label>
          <label class="field">
            <span class="field__label">Description</span>
            <input
              class="input"
              name="description"
              value={props.group.description}
              disabled={!props.canAdmin}
            />
          </label>
          {props.canAdmin ? (
            <div class="form__actions">
              <button class="btn btn--primary" type="submit">
                Save group
              </button>
            </div>
          ) : (
            <p class="muted">Only an administrator of this group can change these.</p>
          )}
        </form>
      </SettingsCard>

      <SettingsCard title="Avatar">
        <div class="cluster avatar-row">
          <Avatar login={props.group.login} size={64} version={props.group.avatar} />
          {props.canAdmin ? (
            <form
              method="post"
              action={`/groups/${props.group.login}/avatar`}
              class="inline-form"
              encType="multipart/form-data"
            >
              <label class="visually-hidden" for="group-avatar">
                Avatar image
              </label>
              <input
                class="input"
                id="group-avatar"
                type="file"
                name="avatar"
                accept="image/png,image/jpeg,image/webp"
                required
              />
              <button class="btn" type="submit">
                Upload
              </button>
            </form>
          ) : null}
        </div>
        <p class="field__hint">
          PNG, JPEG or WebP, 1 MiB or smaller. Without one, the group gets a generated tile.
        </p>
      </SettingsCard>

      <SettingsCard title="Membership">
        <p class="muted">
          {korrekt
            ? "Korrekt decides who is in this group. What the identity provider claims about it is ignored."
            : "The identity provider decides who is in this group, from the claims it sends. The roster below is not consulted for access."}
        </p>

        <form
          method="post"
          action={`/groups/${props.group.login}/settings/membership`}
          class="form"
        >
          <fieldset class="field field--group" disabled={!props.canAdmin}>
            <legend class="field__label">Who decides membership</legend>
            <label class="check-row">
              <input type="radio" name="membership_source" value="korrekt" checked={korrekt} />
              <span>
                <b>Korrekt</b> — manage the roster here. Works with no identity provider, and with
                one that sends no groups.
              </span>
            </label>
            <label class="check-row">
              <input type="radio" name="membership_source" value="idp" checked={!korrekt} />
              <span>
                <b>Identity provider</b> — the read and write claims decide. IdP groups win,
                including an empty list.
              </span>
            </label>
          </fieldset>
          {props.canAdmin ? (
            <div class="form__actions">
              <button class="btn btn--primary" type="submit">
                Save membership source
              </button>
            </div>
          ) : null}
        </form>

        {korrekt ? (
          roster.length === 0 ? (
            <p class="muted">Nobody yet. The first person added as an admin can add others.</p>
          ) : (
            <ul class="list">
              {roster.map((login) => (
                <li class="list__row">
                  <div class="list__main">
                    <div class="list__title">
                      <a href={`/users/${login}`}>{login}</a>
                    </div>
                    <div class="list__meta">
                      {props.membership.admins.includes(login) ? "admin" : "member"}
                    </div>
                  </div>
                  {props.canAdmin ? (
                    <div class="list__end">
                      <a
                        class="btn btn--sm btn--quiet"
                        href={`/groups/${props.group.login}/members/${login}/remove`}
                      >
                        Remove {login}
                      </a>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )
        ) : (
          <p class="muted">
            Changing this roster here would change nothing: switch the source to Korrekt first.
          </p>
        )}
      </SettingsCard>

      {props.canAdmin && korrekt ? (
        <SettingsCard title="Add someone">
          <form method="post" action={`/groups/${props.group.login}/members`} class="form">
            <div class="field-row">
              <label class="field">
                <span class="field__label">Login</span>
                <input class="input" name="login" required placeholder="octocat" />
              </label>
              <label class="field">
                <span class="field__label">Role</span>
                <select class="select" name="role">
                  <option value="member">member</option>
                  <option value="admin">admin</option>
                </select>
              </label>
            </div>
            <input type="hidden" name="action" value="add" />
            <div class="form__actions">
              <button class="btn btn--primary" type="submit">
                Add
              </button>
            </div>
          </form>
        </SettingsCard>
      ) : null}

      <GroupWebhooks
        group={props.group}
        canAdmin={props.canAdmin}
        webhooks={props.webhooks}
        deliveries={props.deliveries}
      />

      {props.canAdmin ? (
        <SettingsCard title="Delete this group">
          <p class="muted">
            Deleting a group removes its roster and its teams. It is refused while the group still
            owns repositories: delete those first, or they become state nobody administers.
          </p>
          <form method="post" action={`/groups/${props.group.login}/delete`} class="form">
            <label class="check-row">
              <input type="checkbox" name="confirm" value="1" required />
              <span>I understand this cannot be undone</span>
            </label>
            <div class="form__actions">
              <button class="btn btn--danger" type="submit">
                Delete {props.group.name || props.group.login}
              </button>
            </div>
          </form>
        </SettingsCard>
      ) : null}
    </SettingsLayout>
  );
}
