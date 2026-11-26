import type { IssueSummary } from "../pages";

/**
 * The four arrangements of one list (0097). A view owns no rows: it reads the list the
 * console already fetched and answers it in a different shape, so nothing here writes,
 * and nothing here is cached between requests.
 */

export const CONSOLE_VIEWS = ["board", "backlog", "issues", "gantt"] as const;
export type ConsoleView = (typeof CONSOLE_VIEWS)[number];

/** The view a `?view=` names, or the list when it names nothing this console draws. */
export function consoleView(value?: string | null): ConsoleView {
  return CONSOLE_VIEWS.find((view) => view === value) ?? "issues";
}

/** 0094's closed vocabulary, best first. A priority outside it ranks as unset. */
const PRIORITY_ORDER = ["urgent", "high", "medium", "low"];

export function priorityRank(priority?: string | null): number {
  const index = priority ? PRIORITY_ORDER.indexOf(priority) : -1;
  return index === -1 ? PRIORITY_ORDER.length : index;
}

/** Colour carries state, so only urgent and high earn one; the word carries the rung. */
export function priorityPill(priority?: string | null): string | undefined {
  if (priority === "urgent") return "pill pill--fail";
  if (priority === "high") return "pill pill--warn";
  if (priority) return "pill pill--plain";
  return undefined;
}

const DAY = 86_400_000;
const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const LONG_MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** A date-only field at UTC midnight. Anything that is not `YYYY-MM-DD` is no date. */
export function dayValue(value?: string | null): number | null {
  const match = value ? /^(\d{4})-(\d{2})-(\d{2})/.exec(value) : null;
  if (!match) return null;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

function isoDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** "20 Nov": the day a date field names, without the year the window already fixes. */
export function formatDay(value?: string | null): string | null {
  const ms = dayValue(value);
  if (ms === null) return null;
  const date = new Date(ms);
  return `${date.getUTCDate()} ${SHORT_MONTHS[date.getUTCMonth()]}`;
}

/** "9 November": a view head names the span it draws. */
export function formatLongDay(value: string): string {
  const date = new Date(dayValue(value) ?? 0);
  return `${date.getUTCDate()} ${LONG_MONTHS[date.getUTCMonth()]}`;
}

/**
 * The backlog: no milestone and no start (0097). A due date alone keeps its place — a
 * deadline is not a plan. Priority, then the soonest due (unset last), then the newest
 * number: a reading of the fields, never a stored rank.
 */
export function backlogRows(issues: IssueSummary[]): IssueSummary[] {
  return issues
    .filter((issue) => !issue.milestone && !issue.start_on)
    .sort((left, right) => {
      const rank = priorityRank(left.priority) - priorityRank(right.priority);
      if (rank !== 0) return rank;
      const due = (dayValue(left.due_on) ?? Infinity) - (dayValue(right.due_on) ?? Infinity);
      if (due !== 0) return due;
      return right.number - left.number;
    });
}

export interface GanttWindow {
  start: string;
  end: string;
  /** One ISO day per column, from the Monday before the earliest date to the Sunday after. */
  days: string[];
  /** Today's column, or null when the injected clock gave no date to place. */
  todayIndex: number | null;
}

/**
 * The Monday on or before the earliest date to the Sunday on or after the latest. A week
 * is the unit a scale is read in, so the axis starts and ends on week edges; `null` when
 * nothing in the list has a date and there is no axis to draw (0097).
 */
export function ganttWindow(issues: IssueSummary[], today: string): GanttWindow | null {
  let earliest = Infinity;
  let latest = -Infinity;
  for (const issue of issues) {
    for (const value of [issue.start_on, issue.due_on]) {
      const ms = dayValue(value);
      if (ms === null) continue;
      earliest = Math.min(earliest, ms);
      latest = Math.max(latest, ms);
    }
  }
  if (!Number.isFinite(earliest) || !Number.isFinite(latest)) return null;

  const weekday = (ms: number) => new Date(ms).getUTCDay();
  const start = earliest - ((weekday(earliest) + 6) % 7) * DAY;
  const end = latest + ((7 - weekday(latest)) % 7) * DAY;
  const days: string[] = [];
  for (let ms = start; ms <= end; ms += DAY) days.push(isoDay(ms));

  const todayMs = dayValue(today);
  const todayIndex = todayMs === null ? null : Math.round((todayMs - start) / DAY);
  return { start: isoDay(start), end: isoDay(end), days, todayIndex };
}

export interface GanttMonth {
  label: string;
  /** 1-based, inclusive: the columns the month covers. */
  from: number;
  to: number;
}

export interface GanttTick {
  label: string;
  /** 1-based column. */
  column: number;
}

/**
 * Day columns read as a ruler: a month across its days, and a label on each Monday. A
 * number alone repeats with no month to belong to, so the first tick and the first tick of
 * a new month name it.
 */
export function ganttScale(days: string[]): { months: GanttMonth[]; ticks: GanttTick[] } {
  const months: GanttMonth[] = [];
  const ticks: GanttTick[] = [];
  let lastTickMonth: number | null = null;
  days.forEach((day, index) => {
    const date = new Date(dayValue(day) ?? 0);
    const month = date.getUTCMonth();
    const year = date.getUTCFullYear();
    const open = months.at(-1);
    if (open && open.label === `${LONG_MONTHS[month]} ${year}`) open.to = index + 1;
    else months.push({ label: `${LONG_MONTHS[month]} ${year}`, from: index + 1, to: index + 1 });

    if (date.getUTCDay() !== 1) return;
    const label =
      lastTickMonth === month ? String(date.getUTCDate()) : (formatDay(day) ?? String(index + 1));
    lastTickMonth = month;
    ticks.push({ label, column: index + 1 });
  });
  return { months, ticks };
}

export interface GanttGroup {
  key: string;
  title: string;
  dueOn: string | null;
  /** The milestone's own number: the store's order, not an alphabetical one (0097). */
  order: number;
  rows: IssueSummary[];
}

/** Grouped by milestone in milestone-number order, "No milestone" last. */
export function ganttGroups(issues: IssueSummary[]): GanttGroup[] {
  const groups = new Map<string, GanttGroup>();
  for (const issue of issues) {
    const milestone = issue.milestone ?? null;
    const key = milestone ? `milestone:${milestone.number ?? milestone.title}` : "none";
    const group = groups.get(key);
    if (group) {
      group.rows.push(issue);
      continue;
    }
    groups.set(key, {
      key,
      title: milestone?.title ?? "No milestone",
      dueOn: milestone?.due_on ?? null,
      order: milestone?.number ?? Number.POSITIVE_INFINITY,
      rows: [issue],
    });
  }
  return [...groups.values()].sort((left, right) => {
    if (left.key === "none" || right.key === "none") return left.key === "none" ? 1 : -1;
    return left.order - right.order || left.title.localeCompare(right.title);
  });
}

export type GanttMark =
  { kind: "bar"; left: number; width: number; days: number } | { kind: "point"; left: number };

/**
 * What a row draws on its track: a bar from `start_on` to `due_on` inclusive, a point on
 * the due day when there is no start (a bar would draw a beginning the record lacks), and
 * nothing when the record has no date. A start after its due is refused at the write and
 * never repaired here (0097).
 */
export function ganttMark(issue: IssueSummary, window: GanttWindow): GanttMark | null {
  const total = window.days.length;
  const origin = dayValue(window.start) ?? 0;
  const startMs = dayValue(issue.start_on);
  const dueMs = dayValue(issue.due_on);
  const start = startMs === null ? null : Math.round((startMs - origin) / DAY);
  const due = dueMs === null ? null : Math.round((dueMs - origin) / DAY);

  if (start !== null && due !== null) {
    if (due < start) return null;
    return {
      kind: "bar",
      left: (start / total) * 100,
      width: ((due - start + 1) / total) * 100,
      days: due - start + 1,
    };
  }
  if (due !== null) return { kind: "point", left: ((due + 0.5) / total) * 100 };
  return null;
}

/** Today's place on the axis, centred on its day so the line is not the day's left edge. */
export function todayPercent(window: GanttWindow): number | null {
  if (window.todayIndex === null) return null;
  return ((window.todayIndex + 0.5) / window.days.length) * 100;
}
