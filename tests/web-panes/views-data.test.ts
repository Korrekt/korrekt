import { describe, expect, test } from "bun:test";

import type { IssueSummary } from "../../src/web/pages";
import {
  backlogRows,
  consoleView,
  ganttGroups,
  ganttMark,
  ganttScale,
  ganttWindow,
} from "../../src/web/console/views-data";

function issue(overrides: Partial<IssueSummary> & { number: number }): IssueSummary {
  return {
    title: `Issue ${overrides.number}`,
    state: "open",
    labels: [],
    comments: 0,
    updated_at: "2023-11-14T00:00:00Z",
    ...overrides,
  };
}

describe("a view is a projection of the list (0097)", () => {
  test("an unknown view is the list, and the four are the only arrangements", () => {
    expect(["board", "backlog", "issues", "gantt"].map(consoleView)).toEqual([
      "board",
      "backlog",
      "issues",
      "gantt",
    ]);
    expect(consoleView("calendar")).toBe("issues");
    expect(consoleView(undefined)).toBe("issues");
  });

  test("the backlog has no milestone and no start, ordered as 0097 decided", () => {
    const rows = backlogRows([
      issue({ number: 4, milestone: { number: 1, title: "0.4.1" } }),
      issue({ number: 3, priority: "high", due_on: "2023-12-20" }),
      issue({ number: 2, priority: "urgent" }),
      issue({ number: 5, priority: "high", due_on: "2023-11-30" }),
      issue({ number: 6 }),
      issue({ number: 7, priority: "low", start_on: "2023-11-20" }),
      issue({ number: 9, priority: "low" }),
    ]);
    // A due date alone keeps its place; a start or a milestone takes the issue out.
    expect(rows.map((row) => row.number)).toEqual([2, 5, 3, 9, 6]);
  });

  test("the window is Monday to Sunday around every date, with today on it", () => {
    const window = ganttWindow(
      [
        issue({ number: 1, start_on: "2023-11-16", due_on: "2023-11-20" }),
        issue({ number: 2, due_on: "2023-12-11" }),
        issue({ number: 3 }),
      ],
      "2023-11-14",
    );
    expect(window?.start).toBe("2023-11-13");
    expect(window?.end).toBe("2023-12-17");
    expect(window?.days.length).toBe(35);
    expect(window?.days[0]).toBe("2023-11-13");
    expect(window?.days.at(-1)).toBe("2023-12-17");
    // 14 November is the second column, counted from the Monday on or before the start.
    expect(window?.todayIndex).toBe(1);
  });

  test("nothing dated means no axis at all", () => {
    expect(ganttWindow([issue({ number: 1 })], "2023-11-14")).toBeNull();
  });

  test("the scale labels a month across its days and a tick on each Monday", () => {
    const window = ganttWindow(
      [
        issue({ number: 1, start_on: "2023-11-16", due_on: "2023-11-20" }),
        issue({ number: 2, due_on: "2023-12-11" }),
      ],
      "2023-11-14",
    );
    expect(window).not.toBeNull();
    const scale = ganttScale(window?.days ?? []);
    expect(scale.months.map((month) => [month.label, month.from, month.to])).toEqual([
      ["November 2023", 1, 18],
      ["December 2023", 19, 35],
    ]);
    // A number alone repeats; the first tick and a new month's first name the month.
    expect(scale.ticks.map((tick) => [tick.label, tick.column])).toEqual([
      ["13 Nov", 1],
      ["20", 8],
      ["27", 15],
      ["4 Dec", 22],
      ["11", 29],
    ]);
  });

  test("a bar is inclusive and a due date alone is a point", () => {
    const window = ganttWindow(
      [
        issue({ number: 1, start_on: "2023-11-16", due_on: "2023-11-20" }),
        issue({ number: 2, due_on: "2023-12-11" }),
      ],
      "2023-11-14",
    );
    if (!window) throw new Error("the fixture has a date");
    const bar = ganttMark(
      issue({ number: 1, start_on: "2023-11-16", due_on: "2023-11-20" }),
      window,
    );
    expect(bar).toEqual({
      kind: "bar",
      left: (3 / 35) * 100,
      width: (5 / 35) * 100,
      days: 5,
    });
    const point = ganttMark(issue({ number: 2, due_on: "2023-11-18" }), window);
    expect(point).toEqual({ kind: "point", left: (5.5 / 35) * 100 });
    // A start without a due is refused by 0097 and is not repaired into a bar.
    expect(ganttMark(issue({ number: 3, start_on: "2023-11-15" }), window)).toBeNull();
    expect(ganttMark(issue({ number: 4 }), window)).toBeNull();
  });

  test("groups are milestones in number order, and 'No milestone' is last", () => {
    const groups = ganttGroups([
      issue({ number: 1, milestone: { number: 5, title: "0.5" } }),
      issue({ number: 2 }),
      issue({ number: 3, milestone: { number: 2, title: "0.4.1", due_on: "2023-11-28" } }),
      issue({ number: 4, milestone: { number: 2, title: "0.4.1", due_on: "2023-11-28" } }),
    ]);
    expect(groups.map((group) => group.title)).toEqual(["0.4.1", "0.5", "No milestone"]);
    expect(groups[0]?.rows.map((row) => row.number)).toEqual([3, 4]);
    expect(groups[0]?.dueOn).toBe("2023-11-28");
  });
});
