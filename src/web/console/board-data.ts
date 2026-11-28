import type { IssueSummary } from "../pages";

/**
 * The board (0114): seven columns, six of them a decision a person made and one the forge
 * derives.
 *
 * A card is an issue; which column it sits in is the issue's `status`, never a card row's
 * column. `Untriaged` is the absence of a status and `Done` is `state: "closed"`, so nothing
 * here can draw a card in two columns or hide one from all of them.
 */

export type BoardColumnId =
  "maybe" | "not_now" | "todo" | "in_progress" | "on_hold" | "in_review" | "done";

export interface BoardColumnSpec {
  id: BoardColumnId;
  label: string;
  /** The word a drop writes. Untriaged writes an empty one (clears); Done takes no drop. */
  status?: string;
  /** The mark on the head: the column a status-less issue lands in, and the derived one. */
  marker?: "default" | "auto";
  /** `Done` is `state: "closed"` and only closing the issue moves a card there. */
  closed?: boolean;
}

export const BOARD_COLUMNS: readonly BoardColumnSpec[] = [
  { id: "maybe", label: "Untriaged", marker: "default" },
  { id: "not_now", label: "Not now", status: "not_now" },
  { id: "todo", label: "Todo", status: "todo" },
  { id: "in_progress", label: "In progress", status: "in_progress" },
  { id: "on_hold", label: "On hold", status: "on_hold" },
  { id: "in_review", label: "In review", status: "in_review" },
  { id: "done", label: "Done", marker: "auto", closed: true },
];

/** The facts a card draws, taken from the row the console already read. */
export interface BoardCard {
  number: number;
  repo: string;
  title: string;
  state: string;
  /** Absent is Untriaged (0114). */
  status?: string | null;
  labels: Array<{ name: string; color: string }>;
  priority?: string | null;
  /** Seconds, for the age; the closed record says when it was closed instead. */
  updatedAt: number;
  closedAt?: number;
  /** The reader is on the card, which draws the ring rather than a colour (0106). */
  mine: boolean;
  /** The card row's stored order in its board, when one exists (0113). */
  position?: number;
  href: string;
  /** The reader may write this card's repository; a read-only card takes no drop. */
  writable: boolean;
}

export interface BoardColumnData {
  spec: BoardColumnSpec;
  cards: BoardCard[];
}

export interface BoardGroup {
  /** Absent on the ungroupped board: one wall, every repository (0114's default). */
  repo?: string;
  /** The lane's open count, which is what "group by repository" adds. */
  open?: number;
  columns: BoardColumnData[];
}

const seconds = (iso?: string | null): number | undefined => {
  if (!iso) return undefined;
  const at = Date.parse(iso);
  return Number.isFinite(at) ? Math.floor(at / 1000) : undefined;
};

/** One row of the console, as the card the board draws. */
export function boardCard(
  row: IssueSummary,
  options: {
    viewer?: string | null;
    repo?: string;
    href: string;
    position?: number;
    writable?: boolean;
  },
): BoardCard {
  const viewer = options.viewer?.toLowerCase();
  const closedAt = seconds(row.closed_at);
  return {
    repo: row.repo ?? options.repo ?? "",
    number: row.number,
    title: row.title,
    state: row.state,
    status: row.status ?? null,
    labels: row.labels,
    priority: row.priority ?? null,
    updatedAt: seconds(row.updated_at) ?? 0,
    ...(closedAt === undefined ? {} : { closedAt }),
    mine:
      viewer !== undefined &&
      (row.assignees ?? []).some((person) => person.login.toLowerCase() === viewer),
    href: options.href,
    writable: options.writable !== false,
    ...(options.position === undefined ? {} : { position: options.position }),
  };
}

/**
 * The wall's cards, from the rows a page already holds (0114).
 *
 * Three pages draw a wall — `/board` and both issue consoles' `?view=board` — and each of
 * them has a different idea of where a card goes and who may move it. They all come through
 * here, so a card's column, order, write permission and address are decided once.
 */
export function boardCards(
  rows: IssueSummary[],
  options: {
    viewer?: string | null;
    /** The repository console's own key; a row that names its own wins (0112). */
    repo?: string;
    /** Where a card goes when it is clicked: a selection in a console, the issue on `/board`. */
    href: (row: IssueSummary) => string;
    /** The row's stored order on its repository's board, when one exists (0113). */
    position?: (row: IssueSummary) => number | undefined;
    /** Whether the reader may write the row's own repository; absent means every row. */
    writable?: (row: IssueSummary) => boolean;
  },
): BoardCard[] {
  return rows.map((row) => {
    const position = options.position?.(row);
    return boardCard(row, {
      viewer: options.viewer,
      ...(options.repo ? { repo: options.repo } : {}),
      href: options.href(row),
      ...(position === undefined ? {} : { position }),
      writable: options.writable ? options.writable(row) : true,
    });
  });
}

/** The column a card belongs in: closed wins, then its status, then the untriaged default. */
export function columnOf(card: BoardCard): BoardColumnId {
  if (card.state === "closed") return "done";
  const named = BOARD_COLUMNS.find((column) => column.status && column.status === card.status);
  return named?.id ?? "maybe";
}

/** Whole days since the card last moved, which is what its age and its neglect badge say. */
export function ageDays(card: BoardCard, now: number): number {
  const since = card.state === "closed" ? (card.closedAt ?? card.updatedAt) : card.updatedAt;
  return Math.max(0, Math.floor((now - since) / 86_400));
}

/** Past two weeks a card is neglected, and the badge replaces the age it would have shown. */
export const NEGLECT_DAYS = 14;

/**
 * Within a column: a stored position first, then the card that has waited longest. A board
 * record is an ordering (0113), and `updatedAt` is the only order a board that stored none
 * can honestly claim — the card at the top is the one nobody has touched.
 */
export function sortCards(cards: BoardCard[]): BoardCard[] {
  return [...cards].sort(
    (left, right) =>
      (left.position ?? Number.POSITIVE_INFINITY) - (right.position ?? Number.POSITIVE_INFINITY) ||
      left.updatedAt - right.updatedAt,
  );
}

export function buildColumns(cards: BoardCard[]): BoardColumnData[] {
  return BOARD_COLUMNS.map((spec) => ({
    spec,
    cards: sortCards(cards.filter((card) => columnOf(card) === spec.id)),
  }));
}

/** The ungroupped wall: one set of seven columns over every card the filter kept. */
export function boardGroup(cards: BoardCard[]): BoardGroup {
  return { columns: buildColumns(cards) };
}

/** One lane per repository, named in its head; the cards under it stop repeating the name. */
export function repositoryGroups(cards: BoardCard[]): BoardGroup[] {
  const lanes = new Map<string, BoardCard[]>();
  for (const card of cards) {
    const rows = lanes.get(card.repo) ?? [];
    rows.push(card);
    lanes.set(card.repo, rows);
  }
  return [...lanes.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([repo, rows]) => ({
      repo,
      open: rows.filter((card) => card.state === "open").length,
      columns: buildColumns(rows),
    }));
}

/** The wall's grouping: one wall, or one lane per repository on the page that spans them. */
export function boardGroups(cards: BoardCard[], grouped: boolean): BoardGroup[] {
  return grouped ? repositoryGroups(cards) : [boardGroup(cards)];
}
