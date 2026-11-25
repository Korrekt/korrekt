/**
 * Atom 1.0, because a feed is a format and not a dependency.
 *
 * Every value that comes from a record is escaped: a title is user text, and a feed that
 * emits raw markup is an XML injection with a subscriber list.
 */
export interface AtomEntry {
  id: string;
  title: string;
  /** Unix seconds. */
  updated: number;
  link: string;
  summary?: string;
  author?: string;
}

export interface AtomFeedInput {
  /** A stable identifier for the feed itself, usually its own URL. */
  id: string;
  title: string;
  link: string;
  /** Unix seconds of the newest entry, or now for an empty feed. */
  updated: number;
  entries: AtomEntry[];
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

export function atomFeed(input: AtomFeedInput): string {
  const entries = input.entries.map((entry) =>
    [
      "  <entry>",
      `    <id>${escapeXml(entry.id)}</id>`,
      `    <title>${escapeXml(entry.title)}</title>`,
      `    <link rel="alternate" href="${escapeXml(entry.link)}"/>`,
      `    <updated>${iso(entry.updated)}</updated>`,
      ...(entry.author ? [`    <author><name>${escapeXml(entry.author)}</name></author>`] : []),
      ...(entry.summary ? [`    <summary type="text">${escapeXml(entry.summary)}</summary>`] : []),
      "  </entry>",
    ].join("\n"),
  );

  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    `  <id>${escapeXml(input.id)}</id>`,
    `  <title>${escapeXml(input.title)}</title>`,
    `  <link rel="self" href="${escapeXml(input.id)}"/>`,
    `  <link rel="alternate" href="${escapeXml(input.link)}"/>`,
    `  <updated>${iso(input.updated)}</updated>`,
    "  <generator>Korrekt</generator>",
    ...entries,
    "</feed>",
    "",
  ].join("\n");
}
