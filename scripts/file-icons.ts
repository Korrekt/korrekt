/**
 * Vendor the file and folder icons the product draws.
 *
 * Source: Material Icon Theme (MIT), pinned to one commit so the output is reproducible
 * and a re-run cannot quietly pick up a redrawn icon. Run with `bun scripts/file-icons.ts`
 * after changing the list; the two generated files are committed, so a build never needs
 * the network.
 */

import { indexFile, jsFile, notice, partFile, typesFile, type Icon } from "./file-icons-templates";

const SOURCE = "material-extensions/vscode-material-icon-theme";
const PIN = "8e461d1e48b0e66f1927d074e58f09135933dd39";
const BASE = `https://raw.githubusercontent.com/${SOURCE}/${PIN}/icons`;

/** The glyphs the product can name. Adding one here is what makes it available. */
const ICONS = [
  "document",
  "readme",
  "markdown",
  "mdx",
  "license",
  "changelog",
  "contributing",
  "typescript",
  "javascript",
  "react",
  "vue",
  "svelte",
  "angular",
  "astro",
  "rust",
  "python",
  "go",
  "java",
  "kotlin",
  "swift",
  "ruby",
  "php",
  "c",
  "cpp",
  "csharp",
  "fsharp",
  "scala",
  "haskell",
  "elixir",
  "erlang",
  "clojure",
  "lua",
  "dart",
  "zig",
  "nim",
  "julia",
  "r",
  "objective-c",
  "fortran",
  "pascal",
  "groovy",
  "html",
  "css",
  "sass",
  "less",
  "stylus",
  "tailwindcss",
  "graphql",
  "json",
  "yaml",
  "toml",
  "xml",
  "editorconfig",
  "eslint",
  "prettier",
  "tsconfig",
  "npm",
  "nodejs",
  "docker",
  "makefile",
  "cmake",
  "gradle",
  "maven",
  "bazel",
  "nix",
  "console",
  "powershell",
  "vim",
  "jupyter",
  "database",
  "prisma",
  "proto",
  "terraform",
  "kubernetes",
  "nginx",
  "lock",
  "key",
  "pdf",
  "word",
  "powerpoint",
  "table",
  "image",
  "svg",
  "font",
  "audio",
  "video",
  "zip",
  "git",
  "github-actions-workflow",
  "settings",
  "folder-base",
  "folder-git",
  "folder-github",
  "folder-src",
  "folder-test",
  "folder-docs",
  "folder-config",
  "folder-node",
  "folder-public",
  "folder-dist",
  "folder-api",
  "folder-ci",
  "folder-components",
  "folder-images",
  "folder-utils",
  "folder-lib",
  "folder-server",
  "folder-client",
  "folder-scripts",
  "folder-database",
  "folder-docker",
  "folder-typescript",
  "folder-javascript",
  "folder-python",
  "folder-go",
  "folder-rust",
  "folder-markdown",
  "folder-json",
  "folder-css",
  "folder-sass",
  "folder-app",
  "folder-ui",
  "folder-theme",
  "folder-review",
  "folder-mock",
  "folder-coverage",
  "folder-examples",
  "folder-tools",
  "folder-layout",
  "folder-content",
  "folder-download",
  "folder-import",
  "folder-export",
  "folder-temp",
  "folder-update",
  "folder-prisma",
  "folder-firebase",
  "folder-aws",
  "folder-mobile",
];

function normalise(name: string, source: string): Icon {
  const viewBox = /viewBox="([^"]+)"/.exec(source)?.[1];
  if (!viewBox) throw new Error(`${name}: no viewBox`);
  const open = source.indexOf(">");
  const close = source.lastIndexOf("</svg>");
  if (open === -1 || close === -1) throw new Error(`${name}: not an svg`);

  let body = source.slice(open + 1, close);
  // The theme puts a transparent 24×24 square first so an editor shows the icon's box;
  // in a page it is a path that draws nothing.
  body = body.replace(/<path d="M0 0h24v24H0z"\s*\/>/g, "");

  // Ids are document-wide in inline SVG, and two copies of a gradient in one page would
  // collide. A referenced id is namespaced; an unreferenced one is dropped.
  for (const match of [...body.matchAll(/id="([^"]+)"/g)]) {
    const id = match[1]!;
    body = body.includes(`url(#${id})`)
      ? body
          .replaceAll(`id="${id}"`, `id="${name}-${id}"`)
          .replaceAll(`url(#${id})`, `url(#${name}-${id})`)
      : body.replaceAll(` id="${id}"`, "");
  }

  body = body
    .replace(/\s*\n\s*/g, "")
    .replace(/>\s+</g, "><")
    .trim();
  return { viewBox, body };
}

const entries: Array<[string, Icon]> = [];
for (const name of ICONS) {
  const response = await fetch(`${BASE}/${name}.svg`);
  if (!response.ok) throw new Error(`${name}: ${response.status} ${response.statusText}`);
  entries.push([name, normalise(name, await response.text())]);
}
entries.sort(([left], [right]) => left.localeCompare(right));

/** Which document each icon belongs to. A name that is not a folder and not a language is a
 * document: media, config, packaging, a service. The split exists only so no one file
 * outgrows the repository's line budget; the product joins them back into one lookup. */
const DOCUMENTS = new Set([
  "audio",
  "changelog",
  "console",
  "contributing",
  "database",
  "docker",
  "document",
  "editorconfig",
  "eslint",
  "font",
  "git",
  "github-actions-workflow",
  "image",
  "key",
  "kubernetes",
  "license",
  "lock",
  "pdf",
  "powerpoint",
  "prettier",
  "readme",
  "settings",
  "svg",
  "table",
  "video",
  "word",
  "zip",
]);

const folders = entries.filter(([name]) => name.startsWith("folder-"));
const languages = entries.filter(([name]) => !name.startsWith("folder-") && !DOCUMENTS.has(name));
const documents = entries.filter(([name]) => !name.startsWith("folder-") && DOCUMENTS.has(name));
if (folders.length + languages.length + documents.length !== entries.length) {
  throw new Error("an icon landed in no part");
}
const named = new Set([...folders, ...languages, ...documents].map(([name]) => name));
for (const [name] of entries) if (!named.has(name)) throw new Error(`${name} landed nowhere`);

const root = new URL("..", import.meta.url).pathname;
const iconDir = `${root}src/web/file-icons`;
const header = notice(SOURCE, PIN);
await Bun.write(`${iconDir}/types.ts`, typesFile());
await Bun.write(
  `${iconDir}/folders.ts`,
  partFile(
    header,
    "FOLDER_ICONS",
    "The folder marks: a directory named for what it holds.",
    folders,
  ),
);
await Bun.write(
  `${iconDir}/languages.ts`,
  partFile(
    header,
    "LANGUAGE_ICONS",
    "Language and build-tool marks: what a source file is written in.",
    languages,
  ),
);
await Bun.write(
  `${iconDir}/documents.ts`,
  partFile(
    header,
    "DOCUMENT_ICONS",
    "Document, media, config and service marks: the files that are not code.",
    documents,
  ),
);
await Bun.write(`${iconDir}/index.ts`, indexFile(header));
await Bun.write(`${root}docs/contributor/design/file-icons.js`, jsFile(entries, SOURCE, PIN));
// `JSON.stringify` quotes the way JSON does; the repository is formatted by `bun fmt`,
// so the generated files are run through it rather than committed in a second style.
const formatted = Bun.spawnSync(
  [process.execPath, "fmt", iconDir, `${root}docs/contributor/design/file-icons.js`],
  { stdout: "inherit", stderr: "inherit" },
);
if (formatted.exitCode !== 0) {
  throw new Error("bun fmt refused the generated icons");
}
console.log(`wrote ${entries.length} icons`);
