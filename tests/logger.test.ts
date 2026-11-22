import { describe, expect, test } from "bun:test";

import { createLogger } from "../src/lib/logger";

describe("structured logger", () => {
  test("writes one JSON object with base and call fields", () => {
    const lines: string[] = [];
    const logger = createLogger({
      name: "test",
      level: "debug",
      base: { component: "hooks" },
      sink: (line) => lines.push(line),
      now: () => 1_700_000_000_000,
    });
    logger.info("delivered", { status: 202, event: "push" });
    expect(lines.length).toBe(1);
    const record = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(record).toMatchObject({
      level: "info",
      service: "test",
      message: "delivered",
      component: "hooks",
      status: 202,
      event: "push",
    });
    expect(record.time).toBe("2023-11-14T22:13:20.000Z");
  });

  test("honours the level and supports text output", () => {
    const lines: string[] = [];
    const logger = createLogger({
      name: "test",
      level: "warn",
      format: "text",
      sink: (line) => lines.push(line),
    });
    logger.info("hidden");
    logger.warn("shown", { count: 1 });
    expect(lines).toEqual(["WARN test shown count=1"]);
  });
});
