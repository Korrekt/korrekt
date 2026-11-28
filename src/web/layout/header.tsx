import { Icon } from "../icons";
import { RepoAvatar } from "../pages";
import { HeaderNav } from "./nav";
import { HeaderTools } from "./tools";
import type { LayoutProps } from "./types";

/**
 * Two rows, each with one job: who you are and what you can search, then where you can go.
 * A single row put the sections between a search field and an avatar, where they read as
 * links rather than as places.
 */
export function ShellHeader(props: LayoutProps) {
  return (
    <header class="header">
      <div class="header__top wrap">
        <a class="brand" href="/" aria-label="Korrekt">
          <span class="brand__mark">K</span>
          <span class="brand__word">Korrekt</span>
        </a>

        {/* The scope you are in, next to the logo, and the way out of it. The pill
                    used to be a link with a chevron, which promised a menu that did not
                    exist; it is a menu, and the panel is the list of scopes. */}
        {props.scopes && props.scopes.length > 0 ? (
          <details class="menu scope">
            <summary class="menu__trigger context">
              {/* The place's own icon when it has one (0108); the glyph otherwise, so the
                  pill does not change shape around a repository that never uploaded one. */}
              {props.context?.avatar && props.context.leaf ? (
                <RepoAvatar
                  repo={`${props.context.owner}/${props.context.leaf}`}
                  version={props.context.avatar}
                  size={17}
                />
              ) : (
                <Icon name={props.context?.icon ?? "globe"} size={17} />
              )}
              {props.context ? (
                <>
                  <span class="context__name">{props.context.owner}</span>
                  {props.context.leaf ? (
                    <>
                      <span class="context__sep">/</span>
                      <span class="context__leaf">{props.context.leaf}</span>
                    </>
                  ) : null}
                </>
              ) : (
                <span class="context__leaf">All repositories</span>
              )}
              <Icon name="chevron-down" size={16} class="context__chev" />
            </summary>
            <div class="menu__panel scope__panel">
              <p class="menu__label">Scope</p>
              <div class="menu__group">
                {props.scopes.map((scope) => (
                  <a
                    class="menu__item"
                    href={scope.href}
                    aria-current={scope.current ? "page" : undefined}
                  >
                    {scope.avatar ? (
                      <RepoAvatar repo={scope.label} version={scope.avatar} size={16} />
                    ) : (
                      <Icon name={scope.icon} size={16} />
                    )}
                    <span>{scope.label}</span>
                    {scope.locked ? (
                      <span class="scope__lock" aria-label="Private repository">
                        <Icon name="lock" size={14} />
                      </span>
                    ) : null}
                    {scope.current ? (
                      <span class="scope__check" aria-label="Current scope">
                        <Icon name="check" size={16} />
                      </span>
                    ) : null}
                  </a>
                ))}
              </div>
            </div>
          </details>
        ) : null}

        <form class="search" method="get" action="/search" role="search">
          <span class="search__icon" aria-hidden="true">
            <Icon name="search" size={18} />
          </span>
          <input
            type="search"
            name="q"
            placeholder="Search repositories, issues, people"
            aria-label="Search"
          />
          <kbd>/</kbd>
        </form>
        <HeaderTools {...props} />
      </div>
      <HeaderNav {...props} />
    </header>
  );
}
