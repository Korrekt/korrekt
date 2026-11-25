import { listTreeBlobs } from "../../../enroute/git/tree";
import { type GraphQLContext } from "./core";
import { type RepoObject } from "./objects/repository";

/**
 * Repository languages and licence: read from the default branch's tree, never guessed.
 *
 * GitHub ranks languages by bytes. Enroute's `ListTree` carries no sizes on purpose — a
 * size would cost a read of every blob — so `LanguageEdge.size` here counts *files*, and
 * the percentages `gh repo view` derives from it are a file-extension heuristic. That is
 * stated in `docs/user/gh-cli.md` rather than implied.
 *
 * The scan is bounded and honest about being bounded: a tree that cannot be read, or one
 * the listing truncated, answers `null`/empty instead of a percentage list computed over
 * part of a repository.
 */

export interface LanguageInfo {
  name: string;
  color: string | null;
}

/** GitHub's own colours, so the bar in the UI and `Language.color` agree. */
export const LANGUAGES_BY_EXTENSION: Record<string, LanguageInfo> = {
  ts: { name: "TypeScript", color: "#3178c6" },
  tsx: { name: "TypeScript", color: "#3178c6" },
  js: { name: "JavaScript", color: "#f1e05a" },
  jsx: { name: "JavaScript", color: "#f1e05a" },
  mjs: { name: "JavaScript", color: "#f1e05a" },
  cjs: { name: "JavaScript", color: "#f1e05a" },
  py: { name: "Python", color: "#3572A5" },
  go: { name: "Go", color: "#00ADD8" },
  rs: { name: "Rust", color: "#dea584" },
  java: { name: "Java", color: "#b07219" },
  kt: { name: "Kotlin", color: "#A97BFF" },
  kts: { name: "Kotlin", color: "#A97BFF" },
  rb: { name: "Ruby", color: "#701516" },
  php: { name: "PHP", color: "#4F5D95" },
  c: { name: "C", color: "#555555" },
  h: { name: "C", color: "#555555" },
  cc: { name: "C++", color: "#f34b7d" },
  cpp: { name: "C++", color: "#f34b7d" },
  cxx: { name: "C++", color: "#f34b7d" },
  hpp: { name: "C++", color: "#f34b7d" },
  cs: { name: "C#", color: "#178600" },
  swift: { name: "Swift", color: "#F05138" },
  scala: { name: "Scala", color: "#c22d40" },
  sh: { name: "Shell", color: "#89e051" },
  bash: { name: "Shell", color: "#89e051" },
  zsh: { name: "Shell", color: "#89e051" },
  sql: { name: "SQL", color: null },
  lua: { name: "Lua", color: "#000080" },
  pl: { name: "Perl", color: "#0298c3" },
  pm: { name: "Perl", color: "#0298c3" },
  r: { name: "R", color: "#198CE7" },
  ex: { name: "Elixir", color: "#6e4a7e" },
  exs: { name: "Elixir", color: "#6e4a7e" },
  erl: { name: "Erlang", color: "#B83998" },
  hs: { name: "Haskell", color: "#5e5086" },
  zig: { name: "Zig", color: "#ec915c" },
  dart: { name: "Dart", color: "#00B4AB" },
  vue: { name: "Vue", color: "#41b883" },
  svelte: { name: "Svelte", color: "#ff3e00" },
  html: { name: "HTML", color: "#e34c26" },
  htm: { name: "HTML", color: "#e34c26" },
  css: { name: "CSS", color: "#563d7c" },
  scss: { name: "SCSS", color: "#c6538c" },
  md: { name: "Markdown", color: "#083fa1" },
  markdown: { name: "Markdown", color: "#083fa1" },
  json: { name: "JSON", color: null },
};

/**
 * A heuristic, and only a heuristic: the extension is the whole signal. Files with no
 * known extension — `Makefile`, `.gitignore`, an image — contribute nothing, so a
 * repository of those reports no languages rather than a plausible-looking guess.
 */
export function languageOfPath(path: string): LanguageInfo | undefined {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  // A dotfile (`.gitignore`) has no extension, and neither has `Makefile`.
  if (dot <= 0) return undefined;
  return LANGUAGES_BY_EXTENSION[base.slice(dot + 1).toLowerCase()];
}

/**
 * One tree read per request per repository. `gh repo view --json
 * latestRelease,languages,licenseInfo,primaryLanguage` sends a single query, so without
 * this the languages, the primary language and the licence would walk the tree three times.
 * The cache is keyed on the context object, which the route builds per request, so nothing
 * outlives the request that read it.
 */
export const treeByRequest = new WeakMap<
  GraphQLContext,
  Map<string, Promise<Map<string, string> | undefined>>
>();

export function defaultBranchTree(
  ctx: GraphQLContext,
  repo: RepoObject,
): Promise<Map<string, string> | undefined> {
  let perRequest = treeByRequest.get(ctx);
  if (!perRequest) {
    perRequest = new Map();
    treeByRequest.set(ctx, perRequest);
  }

  const cached = perRequest.get(repo.key);
  if (cached) return cached;

  const pending = readDefaultBranchTree(ctx, repo).catch(() => undefined);
  perRequest.set(repo.key, pending);
  return pending;
}

export async function readDefaultBranchTree(
  ctx: GraphQLContext,
  repo: RepoObject,
): Promise<Map<string, string> | undefined> {
  const refName = repo.defaultBranch.startsWith("refs/")
    ? repo.defaultBranch
    : `refs/heads/${repo.defaultBranch}`;
  const refs = await ctx.deps.enroute.listRefs(repo.key);
  const head = refs.refs.find((ref) => ref.name === refName)?.objectId;
  if (!head) return undefined;
  return listTreeBlobs(ctx.deps.enroute, repo.key, head);
}

export interface LanguageTotal extends LanguageInfo {
  files: number;
}

export async function repositoryLanguages(
  ctx: GraphQLContext,
  repo: RepoObject,
): Promise<LanguageTotal[]> {
  const tree = await defaultBranchTree(ctx, repo);
  if (!tree) return [];

  const totals = new Map<string, LanguageTotal>();
  for (const path of tree.keys()) {
    const language = languageOfPath(path);
    if (!language) continue;
    const total = totals.get(language.name) ?? { ...language, files: 0 };
    total.files += 1;
    totals.set(language.name, total);
  }

  // Largest first, so `primaryLanguage` is the head of the list gh is already reading.
  // Ties break on name, because equal counts would otherwise inherit listing order.
  return [...totals.values()].sort(
    (left, right) => right.files - left.files || left.name.localeCompare(right.name),
  );
}

export interface LicenseFacts {
  key: string;
  name: string;
  nickname: string;
  spdxId: string;
}

/**
 * Recognised by what the file says, not by what it is called. Each test is a pair of
 * phrases the licence itself carries and its look-alikes do not: Apache 1.1 lacks
 * `version 2.0`, BSD-2-Clause lacks the third clause, LGPL and AGPL lack the bare
 * `GNU GENERAL PUBLIC LICENSE` title, and MIT-0 lacks the attribution sentence. A file
 * that matches none of them is a licence this forge cannot name, and `null` says so — a
 * guess is worse than an admission, because `gh repo view` prints it as fact.
 */
export const LICENSE_SIGNATURES: Array<LicenseFacts & { matches: (text: string) => boolean }> = [
  {
    spdxId: "Apache-2.0",
    key: "apache-2.0",
    name: "Apache License 2.0",
    nickname: "Apache 2.0",
    matches: (text) => text.includes("apache license") && text.includes("version 2.0"),
  },
  {
    spdxId: "GPL-3.0",
    key: "gpl-3.0",
    name: "GNU General Public License v3.0",
    nickname: "GNU GPLv3",
    matches: (text) => text.includes("gnu general public license") && text.includes("version 3"),
  },
  {
    spdxId: "ISC",
    key: "isc",
    name: "ISC License",
    nickname: "ISC",
    matches: (text) =>
      text.includes("permission to use, copy, modify, and/or distribute this software"),
  },
  {
    spdxId: "BSD-3-Clause",
    key: "bsd-3-clause",
    name: 'BSD 3-Clause "New" or "Revised" License',
    nickname: "BSD 3-Clause",
    matches: (text) =>
      text.includes("redistribution and use in source and binary forms") &&
      text.includes("neither the name of"),
  },
  {
    spdxId: "MIT",
    key: "mit",
    name: "MIT License",
    nickname: "MIT",
    matches: (text) =>
      text.includes("permission is hereby granted, free of charge") &&
      text.includes("the above copyright notice and this permission notice shall be included"),
  },
];

/** `LICENSE`, `LICENSE.md`, `COPYING`, `LICENCE-MIT`, `UNLICENSE`, … */
export const LICENSE_FILE = /^(licen[cs]e|copying|unlicense)([-._][a-z0-9._-]+)?$/i;

/** Enough for every licence above in full; the match only reads the head anyway. */
export const LICENSE_READ_BYTES = 64 * 1024;
export const LICENSE_HEAD_CHARS = 4000;

/** Lower rank wins. A bare `LICENSE` is the repository's licence before `LICENSE-MIT` is. */
export function licensePreference(path: string): number {
  const upper = path.toUpperCase();
  if (upper === "LICENSE" || upper === "LICENCE") return 0;
  if (upper === "COPYING") return 1;
  if (/^LICEN[CS]E\.(MD|TXT|RST)$/.test(upper)) return 2;
  return 3;
}

export async function repositoryLicense(
  ctx: GraphQLContext,
  repo: RepoObject,
): Promise<LicenseFacts | null> {
  const tree = await defaultBranchTree(ctx, repo);
  if (!tree) return null;

  // Root only: a licence file in a subdirectory licenses that directory, not the
  // repository, and reporting it would misstate the whole repository's terms.
  const candidate = [...tree.keys()]
    .filter((path) => !path.includes("/") && LICENSE_FILE.test(path))
    .sort(
      (left, right) =>
        licensePreference(left) - licensePreference(right) || left.localeCompare(right),
    )[0];
  if (!candidate) return null;

  const objectId = tree.get(candidate);
  if (!objectId) return null;

  let text: string;
  try {
    const object = await ctx.deps.enroute.getObject(repo.key, objectId, {
      maxBytes: LICENSE_READ_BYTES,
    });
    if (object.header.kind !== "blob") return null;
    text = new TextDecoder().decode(object.data.subarray(0, LICENSE_HEAD_CHARS)).toLowerCase();
  } catch {
    // Unreadable is not "unlicensed": both answer null, which is the only honest answer
    // when the text never arrived.
    return null;
  }

  // Line wrapping differs between copies of the same licence; collapsing whitespace lets
  // one phrase match the text however it was wrapped.
  const normalised = text.replace(/\s+/g, " ");

  for (const signature of LICENSE_SIGNATURES) {
    if (!signature.matches(normalised)) continue;
    const { matches: _matches, ...facts } = signature;
    return facts;
  }

  return null;
}
