/**
 * One-line structured logs.
 *
 * Container log collection wants JSON; a developer wants readable text. Both
 * come from the same call site, and every record carries the service name and
 * stable fields rather than interpolated prose.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  child(fields: LogFields): Logger;
}

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function errorFields(error: unknown): LogFields {
  if (error instanceof Error) {
    return { error: error.message, errorName: error.name, stack: error.stack };
  }
  return { error: String(error) };
}

function textFields(fields: LogFields): string {
  return Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) =>
      typeof value === "string" ? `${key}=${JSON.stringify(value)}` : `${key}=${String(value)}`,
    )
    .join(" ");
}

export function createLogger(input: {
  name: string;
  level?: LogLevel;
  format?: "json" | "text";
  base?: LogFields;
  sink?: (line: string) => void;
  now?: () => number;
}): Logger {
  const level = input.level ?? "info";
  const format = input.format ?? "json";
  const sink = input.sink ?? ((line: string) => console.log(line));
  const now = input.now ?? Date.now;
  const base = input.base ?? {};

  function write(at: LogLevel, message: string, fields: LogFields = {}): void {
    if (ORDER[at] < ORDER[level]) return;
    const merged = { ...base, ...fields };
    if (format === "text") {
      const detail = textFields(merged);
      sink(`${at.toUpperCase()} ${input.name} ${message}${detail ? ` ${detail}` : ""}`);
      return;
    }
    sink(
      JSON.stringify({
        time: new Date(now()).toISOString(),
        level: at,
        service: input.name,
        message,
        ...merged,
      }),
    );
  }

  return {
    debug: (message, fields) => write("debug", message, fields),
    info: (message, fields) => write("info", message, fields),
    warn: (message, fields) => write("warn", message, fields),
    error: (message, fields) => write("error", message, fields),
    child(fields) {
      return createLogger({
        name: input.name,
        level,
        format,
        base: { ...base, ...fields },
        sink,
        now,
      });
    },
  };
}

const configuredLevel = (process.env.KORREKT_LOG_LEVEL ?? "info").toLowerCase();
const level: LogLevel =
  configuredLevel === "debug" || configuredLevel === "warn" || configuredLevel === "error"
    ? configuredLevel
    : "info";

export const log = createLogger({
  name: "korrekt",
  level: process.env.NODE_ENV === "test" ? "error" : level,
  format: process.env.KORREKT_LOG_FORMAT === "text" ? "text" : "json",
});
