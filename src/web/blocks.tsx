import { SETTINGS_NAV, SettingsCard, SettingsLayout, StatusMessage } from "./pages";

/**
 * The people a person has blocked (0087).
 *
 * A block is private: nobody is told they were blocked, the list is the blocker's own, and
 * the page says exactly what a block does — because "block" on a forge with a shared issue
 * tracker must not read as "their issues disappear", which would be a lie.
 */
export function BlockedUsersPage(props: { blocked: string[]; flash?: string; error?: string }) {
  return (
    <SettingsLayout
      title="Settings"
      description="People whose activity you do not see. A block is yours alone: nothing is deleted, and nobody is told."
      active="blocks"
      items={SETTINGS_NAV}
    >
      {props.flash ? <StatusMessage>{props.flash}</StatusMessage> : null}
      {props.error ? (
        <StatusMessage tone="fail">
          <span role="alert">{props.error}</span>
        </StatusMessage>
      ) : null}

      <SettingsCard title="Blocked people">
        <p class="muted">
          A blocked person cannot follow you and you cannot follow them, and their activity is left
          out of your timeline. Their commits, issues and comments stay where they are — a block
          hides, it does not remove — and everyone else still sees them.
        </p>
        {props.blocked.length === 0 ? (
          <p class="muted">You have not blocked anyone.</p>
        ) : (
          <ul class="list">
            {props.blocked.map((login) => (
              <li class="list__row">
                <div class="list__main">
                  <div class="list__title">
                    <a href={`/users/${login}`}>@{login}</a>
                  </div>
                </div>
                <form method="post" action={`/settings/blocks/${login}/remove`}>
                  <button class="btn btn--sm btn--quiet" type="submit">
                    Unblock
                  </button>
                </form>
              </li>
            ))}
          </ul>
        )}
        <form method="post" action="/settings/blocks" class="form">
          <label class="field">
            <span class="field__label">Handle</span>
            <input class="input" name="login" required placeholder="octocat" />
          </label>
          <div class="form__actions">
            <button class="btn btn--primary" type="submit">
              Block
            </button>
          </div>
        </form>
      </SettingsCard>
    </SettingsLayout>
  );
}
