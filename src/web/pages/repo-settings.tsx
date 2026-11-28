import { repoSettingsItems } from "./approval-rules";
import { MirrorCard } from "./mirrors";
import { RepoIconCard } from "./repo-icon";
import { RepoProtectionSettings } from "./repo-protection";
import { SettingsCard, SettingsLayout } from "./page-layout";
import { VisibilityField, visibilityNamed } from "./visibility";
import type { MirrorSummary } from "./mirrors";
import type { RepoSummary } from "./visibility";
import type { ProtectionSummary, WebhookSummary } from "./webhooks";

export function RepoSettingsPage(props: {
  repo: RepoSummary & {
    full_name: string;
    default_branch: string;
    clone_url?: string;
    created_at?: string;
    archived?: boolean;
    homepage?: string | null;
    topics?: string[];
  };
  protections: ProtectionSummary[];
  webhooks: WebhookSummary[];
  teams: Array<{ id: string; name: string }>;
  approvalRules: Array<{ teams: string[]; min_approvals: number }>;
  /** Absent means "not mirrored"; the API is the source of truth for the rest of it (D44). */
  mirror?: MirrorSummary | null;
  iconStatus?: "saved" | "removed";
  section: "general" | "branches" | "webhooks" | "danger";
}) {
  const base = `/${props.repo.full_name}`;
  // Each section answers its own question. One General lede repeated on every tab told a
  // reader on the Danger zone what the repository says about itself, which is not the
  // page they are on.
  const description =
    props.section === "general"
      ? "What this repository says about itself, and who may see it."
      : props.section === "branches"
        ? "Which pushes are refused, and what a pull request must satisfy before it merges."
        : props.section === "webhooks"
          ? "Where this repository reports what happens to it."
          : undefined;

  return (
    <SettingsLayout
      title="Settings"
      description={description}
      active={props.section}
      items={repoSettingsItems(base)}
    >
      {props.section === "general" ? (
        <>
          <RepoIconCard
            repo={props.repo.full_name}
            avatar={props.repo.avatar}
            status={props.iconStatus}
          />

          <SettingsCard title="Repository details">
            <form method="post" action={`${base}/settings`} class="form">
              <label class="field">
                <span class="field__label">Description</span>
                <input class="input" name="description" value={props.repo.description ?? ""} />
              </label>
              <label class="field">
                <span class="field__label">Website</span>
                <input
                  class="input"
                  name="homepage"
                  type="url"
                  value={props.repo.homepage ?? ""}
                  placeholder="https://"
                />
              </label>
              <label class="field">
                <span class="field__label">Topics</span>
                <input
                  class="input"
                  name="topics"
                  value={(props.repo.topics ?? []).join(", ")}
                  placeholder="forge, self-hosted"
                  aria-describedby="repo-topics-hint"
                />
                <span class="field__hint" id="repo-topics-hint">
                  Comma separated, up to 20. Lowercase letters, numbers and dashes.
                </span>
              </label>
              <VisibilityField value={visibilityNamed(props.repo)} />
              <label class="check-row">
                <input type="checkbox" name="archived" value="1" checked={props.repo.archived} />
                <span>Archived — read-only, and the reason is shown on every page</span>
              </label>
              <div class="form__actions">
                <button class="btn btn--primary" type="submit">
                  Save
                </button>
              </div>
            </form>
          </SettingsCard>

          <SettingsCard title="This record">
            <dl class="fact-list">
              <dt>Default branch</dt>
              <dd>
                <code>{props.repo.default_branch}</code>
              </dd>
              <dt>Clone</dt>
              <dd>
                <code>{props.repo.clone_url ?? `/${props.repo.full_name}.git`}</code>
              </dd>
              {props.repo.created_at ? (
                <>
                  <dt>Created</dt>
                  <dd>{props.repo.created_at.slice(0, 10)}</dd>
                </>
              ) : null}
            </dl>
            <p class="muted">
              Renaming is not supported: Enroute keys a repository by its path, and moving a key
              would break every clone URL. Create a new repository and push to it if the name
              mattered.
            </p>
          </SettingsCard>

          <MirrorCard repository={props.repo.full_name} mirror={props.mirror ?? null} />
        </>
      ) : null}

      {props.section === "branches" ? (
        <RepoProtectionSettings
          repo={props.repo}
          protections={props.protections}
          teams={props.teams}
          approvalRules={props.approvalRules}
        />
      ) : null}

      {props.section === "webhooks" ? (
        <>
          <SettingsCard title="Webhooks">
            {props.webhooks.length === 0 ? (
              <p class="muted">No webhooks.</p>
            ) : (
              <ul class="list">
                {props.webhooks.map((hook) => (
                  <li class="list__row">
                    <div class="list__main">
                      <div class="list__title">
                        <code>{hook.config.url}</code>
                      </div>
                      <div class="list__meta">
                        <span>{hook.events.join(", ")}</span>
                        <span>· {hook.active ? "active" : "disabled"}</span>
                        {hook.last_response?.code ? (
                          <span>· last response {hook.last_response.code}</span>
                        ) : null}
                      </div>
                    </div>
                    <div class="list__end">
                      <a
                        class="btn btn--sm"
                        href={`/${props.repo.full_name}/settings/hooks/${hook.id}`}
                      >
                        Deliveries
                      </a>
                      <form
                        method="post"
                        action={`/${props.repo.full_name}/settings/hooks/${hook.id}/ping`}
                      >
                        <button class="btn btn--sm" type="submit">
                          Ping
                        </button>
                      </form>
                      <a
                        class="btn btn--sm btn--quiet"
                        href={`/${props.repo.full_name}/settings/hooks/${hook.id}/delete`}
                      >
                        Delete webhook…
                      </a>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </SettingsCard>

          <SettingsCard title="Add a webhook">
            <form method="post" action={`${base}/settings/hooks`} class="form">
              <label class="field">
                <span class="field__label">Payload URL</span>
                <input
                  class="input"
                  name="url"
                  type="url"
                  required
                  placeholder="https://example.com/hook"
                />
              </label>
              <label class="field">
                <span class="field__label">Events</span>
                <input
                  class="input"
                  name="events"
                  value="push"
                  placeholder="push, issues, pull_request"
                />
                <span class="field__hint">
                  Comma separated. Deliveries are signed with a secret.
                </span>
              </label>
              <label class="field">
                <span class="field__label">Secret</span>
                <input class="input" name="secret" type="password" autocomplete="new-password" />
                <span class="field__hint">
                  Deliveries carry <code>X-Hub-Signature-256</code> when a secret is set.
                </span>
              </label>
              <label class="check-row">
                <input type="checkbox" name="active" value="1" checked /> <span>Active</span>
              </label>
              <div class="form__actions">
                <button class="btn btn--primary" type="submit">
                  Add webhook
                </button>
              </div>
            </form>
          </SettingsCard>
        </>
      ) : null}

      {props.section === "danger" ? (
        <SettingsCard title="Delete this repository">
          <p class="muted">
            Deleting removes Korrekt's review state and asks Enroute to drop the repository and its
            objects. It cannot be undone.
          </p>
          <form method="post" action={`${base}/settings/delete`} class="form">
            <label class="field">
              <span class="field__label">
                Type <code>{props.repo.full_name}</code> to confirm
              </span>
              <input class="input mono" name="confirm" required autocomplete="off" />
            </label>
            <div class="form__actions">
              <button class="btn btn--danger" type="submit">
                Delete this repository
              </button>
              {/* The confirmation pages say "Keep label" and "Keep token"; the settings
                  card owes the same answer. The rail is a way out, but it is not one
                  offered by the thing asking the question. */}
              <a class="btn btn--quiet" href={`${base}/settings/general`}>
                Keep repository
              </a>
            </div>
          </form>
        </SettingsCard>
      ) : null}
    </SettingsLayout>
  );
}
