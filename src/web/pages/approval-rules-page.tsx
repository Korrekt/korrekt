import { RULE_MODES, approverText, carriedRules, repoSettingsItems } from "./approval-rules";
import { SettingsCard, SettingsLayout, StatusMessage } from "./page-layout";
import type { ApprovalRuleDraftInput, ApprovalRuleRecord } from "./approval-rules";
import type { RepoSummary } from "./visibility";

/**
 * Approval rules as settings (0032, 0033).
 *
 * Each rule is a form of its own: the API validates the set on write and refuses with a
 * sentence, so a save either replaces everything or changes nothing. A refusal is shown
 * inside the form that caused it, in the API's words, with the typed values kept.
 */
export function ApprovalRulesPage(props: {
  repo: RepoSummary & { full_name: string };
  floor: number;
  rules: ApprovalRuleRecord[];
  teams?: Array<{ id: string; name: string }>;
  saved?: boolean;
  error?: string;
  /** `add`, `floor`, or the id of the rule form that was refused. */
  errorTarget?: string;
  draft?: ApprovalRuleDraftInput | null;
}) {
  const base = `/${props.repo.full_name}`;
  const action = `/repos/${props.repo.full_name}/approval-rules`;
  const draft = props.draft ?? null;
  const addDraft = draft?.intent === "add" ? draft : null;
  const target = props.errorTarget ?? (props.error ? "add" : undefined);
  const errorFor = (key: string) =>
    props.error && target === key ? (
      <p class="notice notice--fail" role="alert">
        {props.error}
      </p>
    ) : null;

  const fields = (value: {
    pattern: string;
    mode: string;
    count: string;
    optional: boolean;
    label: string;
    approvers: string;
  }) => (
    <>
      <div class="field-row">
        <label>
          Path pattern
          <input
            name="pattern"
            value={value.pattern}
            required
            autocomplete="off"
            placeholder="src/**"
          />
        </label>
        <label>
          Applies to
          <select name="mode">
            {RULE_MODES.map((mode) => (
              <option value={mode.value} selected={mode.value === value.mode}>
                {mode.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div class="field-row">
        <label>
          Approvals needed
          <input name="count" type="number" min="1" max="10" value={value.count} required />
        </label>
        <label>
          Label
          <input
            name="label"
            value={value.label}
            autocomplete="off"
            placeholder="Derived from the approvers when empty"
          />
        </label>
      </div>
      <label>
        Approvers
        <input
          name="approvers"
          value={value.approvers}
          autocomplete="off"
          list="approval-teams"
          placeholder="@dana, acme/frontend"
        />
        <span class="hint">
          Comma separated. A login with no slash is a person; <code>group/team</code> names a team.
          Any user or team may approve, with or without write access.
        </span>
      </label>
      <label class="check">
        <input type="checkbox" name="optional" value="1" checked={value.optional} />
        Optional — the approvers are asked, but the rule never blocks a merge
      </label>
    </>
  );

  return (
    <>
      <SettingsLayout
        title="Settings"
        description="What every pull request must satisfy before it merges: a floor, and path rules on top of it."
        active="approvals"
        items={repoSettingsItems(base)}
      >
        <SettingsCard title="Approval rules">
          {props.teams && props.teams.length > 0 ? (
            // One list for every approver field: a team id is `group/slug`, which nobody
            // types correctly from memory.
            <datalist id="approval-teams">
              {props.teams.map((team) => (
                <option value={team.id}>{team.name}</option>
              ))}
            </datalist>
          ) : null}
          {props.saved ? <StatusMessage>Approval rules saved.</StatusMessage> : null}
          <p class="muted">
            One rule set governs every protected branch. Rules stack from broad to specific, and a
            rule marked exclusive stops broader rules for the paths it claims. Every write is
            validated and audited; a rule that could never be satisfied cannot be saved.
          </p>

          <h3>Floor</h3>
          <form method="post" action={action} class="stack stack--tight">
            <input type="hidden" name="carried" value={carriedRules(props.rules)} />
            {errorFor("floor")}
            <label>
              Approvals required on every pull request
              <input name="floor" type="number" min="0" max="10" value={props.floor} />
              <span class="hint">
                Counts distinct people across the pull request. An approval that satisfies a path
                rule counts here too, so the floor is not an extra pool.
              </span>
            </label>
            <div class="cluster">
              <button class="btn btn--primary" type="submit" name="intent" value="floor">
                Save floor
              </button>
            </div>
          </form>

          <h3>Rules</h3>
          {props.rules.length === 0 ? (
            <p class="muted">
              No path rules yet. Every pull request is governed by the floor above.
            </p>
          ) : (
            <ul class="list">
              {props.rules.map((rule) => {
                const edit = draft?.intent === "save" && draft.id === rule.id ? draft : null;
                const mode = RULE_MODES.find((candidate) => candidate.value === rule.mode);
                return (
                  <li class="list__row">
                    <div class="list__main">
                      <form method="post" action={action} class="stack stack--tight">
                        <input
                          type="hidden"
                          name="carried"
                          value={carriedRules(props.rules, rule.id)}
                        />
                        <input type="hidden" name="floor" value={props.floor} />
                        <input type="hidden" name="id" value={rule.id} />
                        <div class="muted">
                          <code>{rule.pattern}</code> · {mode?.label ?? rule.mode}
                        </div>
                        {errorFor(rule.id)}
                        {fields(
                          edit ?? {
                            pattern: rule.pattern,
                            mode: rule.mode,
                            count: String(rule.count),
                            optional: rule.optional,
                            label: rule.label ?? "",
                            approvers: approverText(rule.approvers),
                          },
                        )}
                        <div class="cluster">
                          <button class="btn btn--primary" type="submit" name="intent" value="save">
                            Save rule
                          </button>
                          <a
                            class="btn btn--quiet"
                            href={`/${props.repo.full_name}/approval-rules/delete?id=${encodeURIComponent(rule.id)}`}
                          >
                            Delete rule…
                          </a>
                        </div>
                      </form>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <h3>Add a rule</h3>
          <form method="post" action={action} class="stack stack--tight">
            <input type="hidden" name="carried" value={carriedRules(props.rules)} />
            <input type="hidden" name="floor" value={props.floor} />
            {errorFor("add")}
            {fields(
              addDraft ?? {
                pattern: "",
                mode: "path",
                count: "1",
                optional: false,
                label: "",
                approvers: "",
              },
            )}
            <div class="cluster">
              <button class="btn btn--primary" type="submit" name="intent" value="add">
                Add rule
              </button>
            </div>
          </form>
        </SettingsCard>
      </SettingsLayout>
    </>
  );
}
