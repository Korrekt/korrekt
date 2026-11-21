import type { Child } from "hono/jsx";

/**
 * The icon set, by hand.
 *
 * There is no icon package on purpose: Hono is the only runtime dependency (D22), and an
 * icon library would arrive with a thousand shapes we will never use. These are drawn on
 * the same 16-unit grid with thick square-capped strokes, so they sit next to the type and
 * the 2px rules instead of floating over them.
 *
 * Icons are decoration: the accessible name always comes from the link or button around
 * them, or from a visually hidden span inside it.
 */
export type IconName =
  | "plus"
  | "chevron-down"
  | "bell"
  | "sun"
  | "moon"
  | "repo"
  | "star"
  | "star-solid"
  | "eye"
  | "eye-solid"
  | "search"
  | "issue"
  | "pull"
  | "group"
  | "check"
  | "comment"
  | "file"
  | "folder";

const PATHS: Record<IconName, Child> = {
  plus: <path d="M8 3.25v9.5M3.25 8h9.5" />,
  "chevron-down": <path d="M3.75 6.25 8 10.5l4.25-4.25" />,
  bell: (
    <>
      <path d="M8 2.25a3.5 3.5 0 0 0-3.5 3.5v2.5L3 10.75h10L11.5 8.25v-2.5A3.5 3.5 0 0 0 8 2.25Z" />
      <path d="M6.25 12.75a1.75 1.75 0 0 0 3.5 0" />
    </>
  ),
  sun: (
    <>
      <circle cx="8" cy="8" r="2.75" />
      <path d="M8 1.25v1.5M8 13.25v1.5M1.25 8h1.5M13.25 8h1.5M3.4 3.4l1.05 1.05M11.55 11.55l1.05 1.05M12.6 3.4l-1.05 1.05M4.45 11.55 3.4 12.6" />
    </>
  ),
  moon: <path d="M13.25 9.5A5.75 5.75 0 0 1 6.5 2.75a5.75 5.75 0 1 0 6.75 6.75Z" />,
  repo: (
    <>
      <path d="M2.75 2.75h10.5v10.5H2.75z" />
      <path d="M5.75 2.75v10.5" />
    </>
  ),
  star: (
    <path d="M8 1.75 9.9 5.85l4.35.55-3.15 2.95.8 4.4L8 11.6l-3.9 2.15.8-4.4L1.75 6.4l4.35-.55Z" />
  ),
  "star-solid": (
    <path
      d="M8 1.75 9.9 5.85l4.35.55-3.15 2.95.8 4.4L8 11.6l-3.9 2.15.8-4.4L1.75 6.4l4.35-.55Z"
      fill="currentColor"
    />
  ),
  eye: (
    <>
      <path d="M1.5 8S3.9 3.75 8 3.75 14.5 8 14.5 8 12.1 12.25 8 12.25 1.5 8 1.5 8Z" />
      <circle cx="8" cy="8" r="1.9" />
    </>
  ),
  "eye-solid": (
    <>
      <path d="M1.5 8S3.9 3.75 8 3.75 14.5 8 14.5 8 12.1 12.25 8 12.25 1.5 8 1.5 8Z" />
      <circle cx="8" cy="8" r="2.4" fill="currentColor" />
    </>
  ),
  search: (
    <>
      <circle cx="7" cy="7" r="4.25" />
      <path d="M10.25 10.25 14 14" />
    </>
  ),
  issue: (
    <>
      <circle cx="8" cy="8" r="5.25" />
      <circle cx="8" cy="8" r="1.6" fill="currentColor" stroke="none" />
    </>
  ),
  pull: (
    <>
      <path d="M4.5 4.75v8.5" />
      <circle cx="4.5" cy="3" r="1.6" />
      <circle cx="11.5" cy="3" r="1.6" />
      <path d="M11.5 4.6v3.15a2.25 2.25 0 0 1-2.25 2.25H6.75" />
      <path d="m8.5 8.25-1.75 1.75 1.75 1.75" />
    </>
  ),
  group: (
    <>
      <circle cx="6" cy="5.25" r="2.25" />
      <path d="M2.25 13.25a3.75 3.75 0 0 1 7.5 0" />
      <path d="M10.75 3.25a2.25 2.25 0 0 1 0 4.25M11.5 9.75a3.75 3.75 0 0 1 2.25 3.5" />
    </>
  ),
  check: <path d="m3.25 8.5 3.25 3.25 6.25-7" />,
  comment: <path d="M14 8.25A4.75 4.75 0 0 1 9.25 13H6.5L3.75 14.75V8.25A4.75 4.75 0 0 1 8.5 3.5h.75A4.75 4.75 0 0 1 14 8.25Z" />,
  file: (
    <>
      <path d="M9.25 2.25H4.75a1 1 0 0 0-1 1v9.5a1 1 0 0 0 1 1h6.5a1 1 0 0 0 1-1V5Z" />
      <path d="M9.25 2.25V5h2.75" />
    </>
  ),
  folder: <path d="M2.25 4.75a1 1 0 0 1 1-1h2.5l1.25 1.5h5.75a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1H3.25a1 1 0 0 1-1-1Z" />,
};

export function Icon(props: { name: IconName; size?: number; class?: string }) {
  const size = props.size ?? 16;
  return (
    <svg
      class={props.class ? `icon ${props.class}` : "icon"}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.75"
      stroke-linecap="square"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[props.name]}
    </svg>
  );
}
