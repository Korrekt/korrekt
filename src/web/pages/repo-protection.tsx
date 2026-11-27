import { SettingsCard } from "./page-layout";
import type { ProtectionSummary } from "./webhooks";

/** A repository's branch protection: the rules in force, and the form that adds one. */
export function RepoProtectionSettings(props: {
  repo: { full_name: string; default_branch: string };
  protections: ProtectionSummary[];
  teams: Array<{ id: string; name: string }>;
  approvalRules: Array<{ teams: string[]; min_approvals: number }>;
}) {
  return (
    <>
      <SettingsCard title="Protection rules">
        {props.protections.length === 0 ? (
          <p class="muted">No protection rules.</p>
        ) : (
          <ul class="list">
            {props.protections.map((rule) => (
              <li class="list__row">
                <div class="list__main">
                  <div class="list__title">
                    <code>{rule.pattern}</code>
                  </div>
                  <div class="list__meta">
                    <span>
                      {rule.required_approvals > 0
                        ? `${rule.required_approvals} approval(s)`
                        : "no approvals required"}
                    </span>
                    <span>
                      · {rule.allow_direct_push ? "direct pushes allowed" : "pull request only"}
                    </span>
                    {rule.block_force ? <span>· no force-push</span> : null}
                    {rule.block_delete ? <span>· no delete</span> : null}
                    {rule.require_thread_resolution ? <span>· every thread resolved</span> : null}
                    {(rule.approval_rules ?? []).length > 0 ? (
                      <span>
                        ·{" "}
                        {(rule.approval_rules ?? [])
                          .map(
                            (approval) =>
                              `${approval.min_approvals} from ${approval.teams
                                .map((team) => `@${team}`)
                                .join(" or ")}`,
                          )
                          .join(" and ")}
                      </span>
                    ) : null}
                  </div>
                </div>
                <div class="list__end">
                  <a
                    class="btn btn--sm btn--quiet"
                    href={`/${props.repo.full_name}/settings/protection/delete?pattern=${encodeURIComponent(rule.pattern)}`}
                  >
                    Remove rule…
                  </a>
                </div>
              </li>
            ))}
          </ul>
        )}
      </SettingsCard>

      <SettingsCard title="Add a rule">
        <form method="post" action={`/${props.repo.full_name}/settings/protection`} class="form">
          <label class="field">
            <span class="field__label">Branch</span>
            <input
              class="input input--narrow mono"
              name="branch"
              value={props.repo.default_branch}
              required
            />
            <span class="field__hint">
              An exact name, or a pattern such as <code>release/*</code>.
            </span>
          </label>
          <label class="field">
            <span class="field__label">Required approvals</span>
            <input
              class="input input--narrow num"
              name="required_approvals"
              type="number"
              min="0"
              max="10"
              value="1"
            />
          </label>
          <label class="check-row">
            <input type="checkbox" name="block_force" value="1" checked />{" "}
            <span>Refuse force-pushes</span>
          </label>
          <label class="check-row">
            <input type="checkbox" name="block_delete" value="1" checked />{" "}
            <span>Refuse deletion</span>
          </label>
          <label class="check-row">
            <input type="checkbox" name="allow_direct_push" value="1" />{" "}
            <span>Allow direct pushes</span>
          </label>
          <label class="check-row">
            <input type="checkbox" name="dismiss_stale" value="1" checked />{" "}
            <span>Dismiss stale approvals</span>
          </label>
          {/* 0102: a conversation fact, not a review count: no approval answers this, so
              the sentence says who can — whoever resolves the thread. */}
          <label class="check-row">
            <input type="checkbox" name="require_thread_resolution" value="1" />{" "}
            <span>
              Require every review thread resolved — the pull cannot merge while a line conversation
              is still open, whoever started it
            </span>
          </label>
          <fieldset class="field field--group">
            <legend class="field__label">Team approvals</legend>
            <p class="field__hint">
              Every row must be satisfied on top of the count above. A team is one of this group's
              teams, and its members are the people the rule counts.
            </p>
            {[0, 1, 2].map((index) => {
              const existing = props.approvalRules[index];
              return (
                <div class="field-row">
                  {/* Three identical "Approvals" / "From team" pairs read as three
                      unrelated fields to a screen reader. The row number makes each
                      control's name unique and keeps a count beside its team. */}
                  <label class="field">
                    <span class="field__label">Approvals for rule {index + 1}</span>
                    <input
                      class="input input--narrow num"
                      name={`approval_count_${index + 1}`}
                      type="number"
                      min="0"
                      max="10"
                      value={existing?.min_approvals ?? 0}
                    />
                  </label>
                  <label class="field">
                    <span class="field__label">From team for rule {index + 1}</span>
                    <select class="select" name={`approval_team_${index + 1}`}>
                      <option value="">—</option>
                      {props.teams.map((team) => (
                        <option value={team.id} selected={existing?.teams.includes(team.id)}>
                          {team.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              );
            })}
            {props.teams.length === 0 ? (
              <p class="muted">
                This group has no teams yet. Create one under Groups to require a team's approval.
              </p>
            ) : null}
          </fieldset>
          <div class="form__actions">
            <button class="btn btn--primary" type="submit">
              Save protection
            </button>
          </div>
        </form>
      </SettingsCard>
    </>
  );
}
