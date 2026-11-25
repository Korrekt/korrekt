import { Icon } from "../icons";
import type { Child } from "hono/jsx";

/**
 * The head every page gets, in the framework's shape: a title at the display size, a lede
 * under it, and the page's actions on the right edge. Pages never set their own margins —
 * the head owns its rhythm, so two pages cannot drift apart.
 */
export function PageHeader(props: { title: string; description?: string; actions?: Child }) {
  return (
    <div class="page__head">
      <div>
        <h1 class="crumbs crumbs--lg">
          <span>{props.title}</span>
        </h1>
        {props.description ? <p class="lede row-gap">{props.description}</p> : null}
      </div>
      {props.actions ? <div class="cluster">{props.actions}</div> : null}
    </div>
  );
}

/**
 * One card of settings: a titled head, then the body. Every settings surface is a stack
 * of these, because a section that is not a card has no boundary and the page turns into
 * a column of labels.
 */
export function SettingsCard(props: {
  title: string;
  id?: string;
  actions?: Child;
  children: Child;
}) {
  return (
    <section class="card" id={props.id}>
      <div class="card__head">
        <h2 class="card__title">{props.title}</h2>
        {props.actions ? <div class="cluster">{props.actions}</div> : null}
      </div>
      <div class="card__body">{props.children}</div>
    </section>
  );
}

/**
 * A page whose only content is one form. The head names it; the card holds the fields, so
 * a creation form is the same object as a settings form rather than a login card that
 * happens to be on a signed-in page.
 */
export function FormPage(props: {
  title: string;
  description?: string;
  actions?: Child;
  children: Child;
}) {
  return (
    <>
      <PageHeader title={props.title} description={props.description} actions={props.actions} />
      <section class="card form-page">
        <div class="card__body">{props.children}</div>
      </section>
    </>
  );
}

/**
 * A confirmation after a redirect. `role="status"` is announced without stealing focus,
 * which is the right behaviour for "saved" and the wrong one for an error the person
 * must act on.
 */
export function StatusMessage(props: { tone?: "brand" | "fail"; children: Child }) {
  return (
    <div
      class={props.tone === "fail" ? "notice notice--fail" : "notice notice--brand"}
      role="status"
    >
      {props.children}
    </div>
  );
}

/**
 * The one page that may use red as a fill. A destructive row stays quiet and names what
 * it removes; this page states the consequence, what survives, and the single action that
 * makes it true. The POST is the only route that mutates.
 */
export function ConfirmPage(props: {
  title: string;
  description?: string;
  /** A short fact beside the permanent badge, e.g. "Member since March". */
  meta?: string;
  consequence: Child;
  /** The things the action does not destroy. Rendered as check-marked rows. */
  stays?: Child;
  action: string;
  submit: string;
  cancelHref: string;
  cancelLabel: string;
  fields?: Array<[string, string]>;
  note?: string;
}) {
  const confirmTitle = props.title.startsWith("Remove ")
    ? "Confirm removal"
    : props.title.startsWith("Delete ")
      ? "Confirm deletion"
      : props.title.startsWith("Stop ")
        ? "Confirm stop"
        : props.title.startsWith("Sign out")
          ? "Confirm sign-out"
          : props.title.startsWith("Un-revoke")
            ? "Confirm un-revoke"
            : props.title;
  return (
    <>
      <PageHeader title={props.title} description={props.description} />
      <section class="confirm">
        <div class="confirm__head">
          <span class="pill pill--fail">Permanent</span>
          {props.meta ? <span class="muted small">{props.meta}</span> : null}
        </div>
        <div class="confirm__body">
          <h2 class="confirm__title">{confirmTitle}</h2>
          <p class="confirm__consequence">{props.consequence}</p>
          {props.stays ? (
            <div class="confirm__stays">
              <h3>What stays</h3>
              {props.stays}
            </div>
          ) : null}
          <form method="post" action={props.action} class="confirm__actions">
            {(props.fields ?? []).map(([name, value]) => (
              <input type="hidden" name={name} value={value} />
            ))}
            <button class="btn btn--danger" type="submit">
              {props.submit}
            </button>
            <a class="btn btn--quiet" href={props.cancelHref}>
              {props.cancelLabel}
            </a>
            {props.note ? <span class="confirm__note">{props.note}</span> : null}
          </form>
        </div>
      </section>
    </>
  );
}

/**
 * The no-JavaScript disclosure a filter desk becomes below 900px (README, Desk).
 *
 * The checkbox is the state and the label is the button; the stylesheet shows the rail as
 * a horizontal strip while it is checked. Without it the rail is `display: none` at that
 * width and everything on it is unreachable, which is the one thing a narrow layout must
 * never do to a navigation.
 */
export function FilterToggle(props: {
  label: string;
  openLabel: string;
  id: string;
  /**
   * The checkbox lives elsewhere in the grid, because the element it reveals is not the
   * label's child: a console's rail is a pane beside the label's bar, not inside it. The
   * label still carries the association with `for`, so the control is one checkbox.
   */
  detached?: boolean;
}) {
  return (
    <label class="filter-toggle" for={props.id}>
      {props.detached ? null : <input class="visually-hidden" type="checkbox" id={props.id} />}
      <Icon name="list" size={16} />
      <span class="filter-toggle__closed">{props.label}</span>
      <span class="filter-toggle__open">{props.openLabel}</span>
    </label>
  );
}

export interface SettingsNavItem {
  label: string;
  href: string;
  key: string;
  /**
   * Which group of the rail the item belongs to (README, Settings: Account, Access,
   * Danger). Absent means the rail's own title is the group, which is what a
   * repository's or a group's settings rail wants: one place, one list.
   */
  group?: string;
}

export function SettingsLayout(props: {
  title: string;
  description?: string;
  active: string;
  items: SettingsNavItem[];
  heading?: string;
  /** The page's one primary, in the head where the mock puts it. */
  actions?: Child;
  children: Child;
}) {
  // The rail's title names the place ("Settings"); the page names the thing being set
  // ("Access tokens"). A page whose head repeats the rail's title tells you nothing.
  const heading =
    props.heading ?? props.items.find((item) => item.key === props.active)?.label ?? props.title;
  // Consecutive items share a group; an item without one belongs to the rail's own title.
  // Insertion order is the declaration order, so the rail reads the way it is written.
  const groups = new Map<string, SettingsNavItem[]>();
  for (const item of props.items) {
    const title = item.group ?? props.title;
    groups.set(title, [...(groups.get(title) ?? []), item]);
  }
  return (
    <>
      <div class="desk desk--filters">
        <FilterToggle id="settings-nav" label="Settings" openLabel="Hide settings" />
        <aside class="rail">
          {[...groups].map(([title, items]) => (
            <div class="rail__group">
              <h2 class="rail__title">{title}</h2>
              {items.map((item) => (
                <a
                  class="rail__item"
                  href={item.href}
                  aria-current={item.key === props.active ? "page" : undefined}
                >
                  {item.label}
                </a>
              ))}
            </div>
          ))}
        </aside>
        <div class="desk__main">
          <div class="page__head page__head--rule">
            <div>
              <h1 class="crumbs">{heading}</h1>
              {props.description ? <p class="lede row-gap">{props.description}</p> : null}
            </div>
            {props.actions ? <div class="cluster">{props.actions}</div> : null}
          </div>
          <div class="settings-body">{props.children}</div>
        </div>
      </div>
    </>
  );
}

/**
 * The account settings rail, in the three groups the framework names (README, Settings).
 *
 * "SSH keys" and "Applications" are not here because the product has neither: there is no
 * SSH (0019) and no third-party application registry. A rail item that opens nothing is
 * worse than a shorter rail.
 */
export const SETTINGS_NAV: SettingsNavItem[] = [
  { key: "profile", label: "Profile", href: "/settings/profile", group: "Account" },
  { key: "appearance", label: "Appearance", href: "/settings/appearance", group: "Account" },
  { key: "emails", label: "Emails", href: "/settings/emails", group: "Account" },
  {
    key: "notifications",
    label: "Notifications",
    href: "/settings/notifications",
    group: "Account",
  },
  { key: "security", label: "Security", href: "/settings/security", group: "Access" },
  { key: "sessions", label: "Sessions", href: "/settings/sessions", group: "Access" },
  { key: "tokens", label: "Access tokens", href: "/settings/tokens", group: "Access" },
  { key: "keys", label: "Signing keys", href: "/settings/keys", group: "Access" },
  { key: "blocks", label: "Blocked people", href: "/settings/blocks", group: "Access" },
  { key: "danger", label: "Delete account", href: "/settings/delete", group: "Danger" },
];
