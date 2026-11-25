import { Icon } from "../icons";

/** A check run or a commit status, in the one shape the pane draws both in. */
export interface CheckRow {
  name: string;
  state: "success" | "pending" | "neutral" | "failure";
  detail: string;
  href?: string | null;
}

/**
 * The checks, one row each: colour and glyph carry the state, and the name links to the run.
 */
export function CheckList(props: { checks: CheckRow[] }) {
  const checks = props.checks;
  return (
    <ul class="stack stack--tight" style="list-style: none; margin: 0; padding: 0">
      {checks.map((row) => (
        <li class="cluster" style="gap: var(--s1)">
          <span class="visually-hidden">{row.state}: </span>
          <span
            class={`state state--${
              row.state === "success"
                ? "open"
                : row.state === "pending"
                  ? "warn"
                  : row.state === "neutral"
                    ? "shut"
                    : "fail"
            } state__icon`}
            aria-hidden="true"
          >
            <Icon
              name={
                row.state === "success"
                  ? "check"
                  : row.state === "pending"
                    ? "circle-dot"
                    : row.state === "neutral"
                      ? "minus"
                      : "x"
              }
              size={15}
            />
          </span>
          {row.href ? (
            <a href={row.href} rel="noopener noreferrer">
              {row.name}
            </a>
          ) : (
            <span>{row.name}</span>
          )}
          <span class="muted">{row.detail}</span>
        </li>
      ))}
    </ul>
  );
}
