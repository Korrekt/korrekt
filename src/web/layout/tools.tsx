import { Icon } from "../icons";
import { Avatar } from "../pages";
import type { LayoutProps } from "./types";

/** The right-hand side of the top row: create, notifications, palette, theme, identity. */
export function HeaderTools(props: LayoutProps) {
  // With System as the choice the server cannot know what the toggle should point at;
  // this is the answer without JavaScript, and the script corrects it on load.
  const nextTheme = props.theme === "dusk" ? "light" : "dusk";

  return (
    <div class="header__tools">
      {props.viewer ? (
        // "New" is a menu, not a link: the thing you want to create is not
        // always a repository.
        <details class="menu">
          <summary class="menu__trigger icon-btn" aria-label="Create new">
            <Icon name="plus" size={20} />
          </summary>
          <div class="menu__panel">
            <a
              class="menu__item"
              href="/new"
              aria-current={props.current === "/new" ? "page" : undefined}
            >
              <Icon name="repo" />
              <span>New repository</span>
            </a>
            <a
              class="menu__item"
              href="/new/issue"
              aria-current={props.current === "/new/issue" ? "page" : undefined}
            >
              <Icon name="issue" />
              <span>New issue</span>
            </a>
            <a
              class="menu__item"
              href="/groups/new"
              aria-current={props.current === "/groups/new" ? "page" : undefined}
            >
              <Icon name="group" />
              <span>New group</span>
            </a>
          </div>
        </details>
      ) : null}

      {/* The dot is a colour, so it cannot be the only carrier of the fact
                      (README, Accessibility): the link's name says what it means. */}
      <a
        class="icon-btn"
        href="/notifications"
        aria-label={props.viewerUnread ? "Notifications, unread" : "Notifications"}
      >
        <Icon name="bell" size={20} />
        {props.viewerUnread ? <span class="icon-btn__dot" aria-hidden="true" /> : null}
      </a>

      {/* The palette is the keyboard door to the whole product; the button is
                      for people who have not learned the shortcut yet. */}
      <button type="button" class="icon-btn palette-open" aria-label="Command palette">
        <Icon name="search" size={20} />
      </button>

      {/* The theme is not about being signed in: a visitor gets it too. */}
      <form class="theme-toggle" method="post" action="/settings/theme">
        <input type="hidden" name="next" value={props.next ?? "/"} />
        <input type="hidden" name="theme" value={nextTheme} />
        <button type="submit" class="icon-btn theme-switch">
          <span aria-hidden="true">
            <Icon name="sun" size={20} class="theme-sun" />
            <Icon name="moon" size={20} class="theme-moon" />
          </span>
          <span class="visually-hidden theme-label">
            {props.theme ? `Switch to ${nextTheme} theme` : "Switch colour theme"}
          </span>
        </button>
      </form>

      {props.viewer ? (
        <details class="menu">
          <summary class="menu__trigger me avatar-btn" aria-label="Your account">
            <Avatar login={props.viewer.login} size={34} version={props.viewerAvatar} />
          </summary>
          <div class="menu__panel">
            <div class="menu__group">
              <p class="menu__label">{props.viewer.login}</p>
              <a
                class="menu__item"
                href={`/users/${props.viewer.login}`}
                aria-current={props.current === `/users/${props.viewer.login}` ? "page" : undefined}
              >
                Profile
              </a>
              <a
                class="menu__item"
                href="/repositories"
                aria-current={props.current === "/repositories" ? "page" : undefined}
              >
                Repositories
              </a>
              <a
                class="menu__item"
                href="/stars"
                aria-current={props.current === "/stars" ? "page" : undefined}
              >
                Stars
              </a>
              <a
                class="menu__item"
                href="/groups"
                aria-current={props.current === "/groups" ? "page" : undefined}
              >
                Groups
              </a>
              <a
                class="menu__item"
                href="/settings/profile"
                aria-current={props.current?.startsWith("/settings") ? "page" : undefined}
              >
                Settings
              </a>
            </div>
            {props.admin ? (
              // Admin is an account action, not a place in the navigation (0106).
              <div class="menu__group">
                <a
                  class="menu__item"
                  href="/admin"
                  aria-current={props.current === "/admin" ? "page" : undefined}
                >
                  Admin
                </a>
              </div>
            ) : null}
            <div class="menu__group">
              <form method="post" action="/logout">
                <button class="menu__item" type="submit">
                  Sign out
                </button>
              </form>
            </div>
          </div>
        </details>
      ) : (
        <a class="btn btn--sm" href="/login">
          Sign in
        </a>
      )}
    </div>
  );
}
