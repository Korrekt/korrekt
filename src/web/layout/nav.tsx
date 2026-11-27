import { Icon, type IconName } from "../icons";
import type { LayoutProps } from "./types";

/**
 * The top level is a tree, not a list of links: these are the places the product has, in
 * the order they matter. A section is marked current here rather than by each page, so a
 * page cannot forget and a link cannot appear twice.
 */
const SECTIONS: { href: string; label: string; icon: IconName; current: RegExp }[] = [
  // Home first (0106): the radar is the front page, and the logo is not a navigation
  // affordance anybody knows about. Notifications is not here because the bell in the
  // masthead is the same page with an unread dot on it, and two doors to one room is how a
  // navigation starts to feel like a maze. Admin is an account action, not a place.
  { href: "/home", label: "Home", icon: "home", current: /^\/home(\/|$)/ },
  {
    href: "/repositories",
    label: "Repositories",
    icon: "repo",
    current: /^\/repositories(\/|$)/,
  },
  { href: "/issues", label: "Issues", icon: "issue", current: /^\/issues(\/|$)/ },
  { href: "/pulls", label: "Pull requests", icon: "pull", current: /^\/pulls(\/|$)/ },
  { href: "/groups", label: "Groups", icon: "group", current: /^\/groups(\/|$)/ },
];

/**
 * The second row of the header. A repository brings its own tabs; everywhere else the
 * sections are the product's five places, plus Admin for an instance administrator.
 */
export function HeaderNav(props: LayoutProps) {
  return (
    <>
      {props.tabs ? (
        // The place owns this row: a repository's own tabs, in the same black
        // strip as the section menu, rather than a second row on paper below it.
        <nav class="header__bottom wrap" aria-label="Sections">
          <div class="tabs">
            {props.tabs.map((tab) => (
              <a class="tab" href={tab.href} aria-current={tab.current ? "page" : undefined}>
                <Icon name={tab.icon} size={18} />
                <span>{tab.label}</span>
                {typeof tab.count === "number" ? (
                  <span class="tab__count num">{tab.count}</span>
                ) : null}
              </a>
            ))}
          </div>
        </nav>
      ) : props.viewer ? (
        <nav class="header__bottom wrap" aria-label="Sections">
          <div class="tabs">
            {SECTIONS.map((section) => (
              <a
                class="tab"
                href={section.href}
                aria-current={
                  props.current && section.current.test(props.current) ? "page" : undefined
                }
              >
                <Icon name={section.icon} size={18} />
                <span>{section.label}</span>
              </a>
            ))}
          </div>
        </nav>
      ) : null}
    </>
  );
}
