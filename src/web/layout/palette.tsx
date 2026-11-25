import { Icon } from "../icons";
import type { LayoutProps } from "./types";

/**
 * One overlay, one keystroke, every page. The list is drawn by the server and filtered
 * locally, so it opens instantly and works on a page whose data never left the server.
 */
export function CommandPalette(props: LayoutProps) {
  return (
    <dialog class="palette-dialog" id="command-palette" aria-label="Command palette">
      <div class="palette__panel">
        <form method="dialog" class="palette__field">
          <Icon name="search" />
          <input type="text" placeholder="Go to, or run a command" aria-label="Command palette" />
          <button type="submit" class="btn btn--link" data-palette-close aria-label="Close">
            <kbd class="key">esc</kbd>
          </button>
        </form>
        <div class="palette__group">
          <p class="palette__group-title">Go to</p>
          <a class="palette__item" href="/issues" data-palette-item data-label="issues">
            <Icon name="issue" />
            Issues<span class="hint">g i</span>
          </a>
          <a class="palette__item" href="/pulls" data-palette-item data-label="pull requests">
            <Icon name="pull" />
            Pull requests<span class="hint">g p</span>
          </a>
          <a class="palette__item" href="/" data-palette-item data-label="repositories home">
            <Icon name="repo" />
            Repositories<span class="hint">g r</span>
          </a>
          <a class="palette__item" href="/groups" data-palette-item data-label="groups teams">
            <Icon name="group" />
            Groups<span class="hint">g g</span>
          </a>
          <a
            class="palette__item"
            href="/notifications"
            data-palette-item
            data-label="notifications inbox"
          >
            <Icon name="bell" />
            Notifications<span class="hint">g n</span>
          </a>
        </div>
        <div class="palette__group">
          <p class="palette__group-title">Actions</p>
          {props.viewer ? (
            <>
              <a
                class="palette__item"
                href="/new"
                data-palette-item
                data-label="new repository create"
              >
                <Icon name="plus" />
                New repository<span class="hint">n r</span>
              </a>
              <a
                class="palette__item"
                href="/new/issue"
                data-palette-item
                data-label="new issue create"
              >
                <Icon name="issue" />
                New issue<span class="hint">n i</span>
              </a>
              <a
                class="palette__item"
                href="/settings/tokens"
                data-palette-item
                data-label="access tokens settings"
              >
                <Icon name="key" />
                Access tokens<span class="hint">, t</span>
              </a>
              <a
                class="palette__item"
                href="/settings/profile"
                data-palette-item
                data-label="settings profile account"
              >
                <Icon name="gear" />
                Settings<span class="hint">, s</span>
              </a>
            </>
          ) : (
            <a class="palette__item" href="/login" data-palette-item data-label="sign in login">
              <Icon name="user" />
              Sign in<span class="hint">↵</span>
            </a>
          )}
          {props.admin ? (
            <a class="palette__item" href="/admin" data-palette-item data-label="admin instance">
              <Icon name="shield" />
              Instance admin
            </a>
          ) : null}
        </div>
        <div class="palette__foot">
          <span class="key">↑</span>
          <span class="key">↓</span>
          <span>move</span>
          <span class="key">↵</span>
          <span>open</span>
          <span class="spacer" />
          <span>
            <span class="key">/</span> or <span class="key">Ctrl K</span> anywhere
          </span>
        </div>
      </div>
    </dialog>
  );
}
