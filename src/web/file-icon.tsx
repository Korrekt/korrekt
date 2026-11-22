import { FILE_ICONS, type FileIconData } from "./file-icons";

/**
 * File and folder type icons (Material Icon Theme, MIT — see `file-icons.ts`).
 *
 * These are the one place the product uses a second icon set. A language or a file type
 * has its own mark and its own colour in every editor people use, and a single-stroke
 * outline cannot carry that: `ts`, `rs` and `md` look identical at 16px when they all
 * share one glyph. The UI's own actions stay Lucide (one stroke grid, one weight); the
 * thing a file *is* comes from here.
 */

/** A name decides its own icon; it beats any extension the name ends in. */
export const FILE_NAME_ICONS: Record<string, string> = {
  ".editorconfig": "editorconfig",
  ".env": "settings",
  ".env.example": "settings",
  ".eslintignore": "eslint",
  ".eslintrc": "eslint",
  ".eslintrc.cjs": "eslint",
  ".eslintrc.js": "eslint",
  ".eslintrc.json": "eslint",
  ".gitattributes": "git",
  ".gitignore": "git",
  ".gitmodules": "git",
  ".prettierignore": "prettier",
  ".prettierrc": "prettier",
  authors: "license",
  "bun.lock": "lock",
  "bun.lockb": "lock",
  "cargo.lock": "lock",
  "cargo.toml": "rust",
  changelog: "changelog",
  "changelog.md": "changelog",
  "cmakelists.txt": "cmake",
  "compose.yaml": "docker",
  "compose.yml": "docker",
  contributing: "contributing",
  "contributing.md": "contributing",
  "docker-compose.yaml": "docker",
  "docker-compose.yml": "docker",
  dockerfile: "docker",
  "eslint.config.js": "eslint",
  "eslint.config.mjs": "eslint",
  gemfile: "ruby",
  "go.mod": "go",
  "go.sum": "go",
  license: "license",
  "license.md": "license",
  "license.txt": "license",
  makefile: "makefile",
  notice: "license",
  "package-lock.json": "npm",
  "package.json": "nodejs",
  "pnpm-lock.yaml": "lock",
  readme: "readme",
  "readme.md": "readme",
  "readme.markdown": "readme",
  "requirements.txt": "python",
  "tsconfig.base.json": "tsconfig",
  "tsconfig.json": "tsconfig",
  "yarn.lock": "lock",
};

export const FILE_EXTENSION_ICONS: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  rs: "rust",
  py: "python",
  pyw: "python",
  go: "go",
  java: "java",
  kt: "kotlin",
  kts: "kotlin",
  swift: "swift",
  rb: "ruby",
  erb: "ruby",
  php: "php",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  cs: "csharp",
  fs: "fsharp",
  fsx: "fsharp",
  scala: "scala",
  sc: "scala",
  hs: "haskell",
  ex: "elixir",
  exs: "elixir",
  erl: "erlang",
  hrl: "erlang",
  clj: "clojure",
  cljs: "clojure",
  cljc: "clojure",
  lua: "lua",
  dart: "dart",
  zig: "zig",
  nim: "nim",
  jl: "julia",
  r: "r",
  m: "objective-c",
  mm: "objective-c",
  f: "fortran",
  f90: "fortran",
  f95: "fortran",
  for: "fortran",
  pas: "pascal",
  pp: "pascal",
  groovy: "groovy",
  html: "html",
  htm: "html",
  css: "css",
  scss: "sass",
  sass: "sass",
  less: "less",
  styl: "stylus",
  graphql: "graphql",
  gql: "graphql",
  json: "json",
  jsonc: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  xml: "xml",
  plist: "xml",
  md: "markdown",
  markdown: "markdown",
  mdx: "mdx",
  txt: "document",
  log: "document",
  sh: "console",
  bash: "console",
  zsh: "console",
  fish: "console",
  ps1: "powershell",
  psm1: "powershell",
  vim: "vim",
  vimrc: "vim",
  ipynb: "jupyter",
  sql: "database",
  db: "database",
  sqlite: "database",
  sqlite3: "database",
  prisma: "prisma",
  proto: "proto",
  tf: "terraform",
  tfvars: "terraform",
  lock: "lock",
  pem: "key",
  key: "key",
  p12: "key",
  pdf: "pdf",
  doc: "word",
  docx: "word",
  rtf: "word",
  odt: "word",
  ppt: "powerpoint",
  pptx: "powerpoint",
  xls: "table",
  xlsx: "table",
  csv: "table",
  tsv: "table",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  ico: "image",
  bmp: "image",
  avif: "image",
  tiff: "image",
  svg: "svg",
  woff: "font",
  woff2: "font",
  ttf: "font",
  otf: "font",
  eot: "font",
  mp3: "audio",
  wav: "audio",
  ogg: "audio",
  flac: "audio",
  m4a: "audio",
  aac: "audio",
  mp4: "video",
  mov: "video",
  webm: "video",
  mkv: "video",
  avi: "video",
  zip: "zip",
  tar: "zip",
  gz: "zip",
  bz2: "zip",
  xz: "zip",
  "7z": "zip",
  rar: "zip",
};

/** Directories whose contents are recognisable from the name alone. */
export const FOLDER_ICONS: Record<string, string> = {
  ".git": "folder-git",
  ".github": "folder-github",
  src: "folder-src",
  source: "folder-src",
  test: "folder-test",
  tests: "folder-test",
  __tests__: "folder-test",
  spec: "folder-test",
  specs: "folder-test",
  doc: "folder-docs",
  docs: "folder-docs",
  documentation: "folder-docs",
  config: "folder-config",
  configs: "folder-config",
  ".config": "folder-config",
  node_modules: "folder-node",
  public: "folder-public",
  static: "folder-public",
  dist: "folder-dist",
  build: "folder-dist",
  out: "folder-dist",
  output: "folder-dist",
  api: "folder-api",
  ci: "folder-ci",
  components: "folder-components",
  images: "folder-images",
  image: "folder-images",
  img: "folder-images",
  assets: "folder-images",
  media: "folder-images",
  utils: "folder-utils",
  util: "folder-utils",
  lib: "folder-lib",
  libs: "folder-lib",
  server: "folder-server",
  client: "folder-client",
  scripts: "folder-scripts",
  script: "folder-scripts",
  bin: "folder-scripts",
  database: "folder-database",
  db: "folder-database",
  migrations: "folder-database",
  docker: "folder-docker",
  ts: "folder-typescript",
  typescript: "folder-typescript",
  js: "folder-javascript",
  javascript: "folder-javascript",
  py: "folder-python",
  python: "folder-python",
  go: "folder-go",
  rust: "folder-rust",
  md: "folder-markdown",
  markdown: "folder-markdown",
  json: "folder-json",
  css: "folder-css",
  styles: "folder-css",
  stylesheets: "folder-css",
  scss: "folder-sass",
  sass: "folder-sass",
  app: "folder-app",
  application: "folder-app",
  ui: "folder-ui",
  theme: "folder-theme",
  themes: "folder-theme",
  review: "folder-review",
  mock: "folder-mock",
  mocks: "folder-mock",
  coverage: "folder-coverage",
  example: "folder-examples",
  examples: "folder-examples",
  samples: "folder-examples",
  tools: "folder-tools",
  tool: "folder-tools",
  layout: "folder-layout",
  layouts: "folder-layout",
  content: "folder-content",
  download: "folder-download",
  downloads: "folder-download",
  import: "folder-import",
  imports: "folder-import",
  export: "folder-export",
  exports: "folder-export",
  temp: "folder-temp",
  tmp: "folder-temp",
  update: "folder-update",
  updates: "folder-update",
  prisma: "folder-prisma",
  firebase: "folder-firebase",
  aws: "folder-aws",
  mobile: "folder-mobile",
};

export function fileIconKey(name: string): string {
  const lower = name.toLowerCase();
  const named = FILE_NAME_ICONS[lower];
  if (named) return named;
  const dot = lower.lastIndexOf(".");
  const extension = dot > 0 ? lower.slice(dot + 1) : "";
  return FILE_EXTENSION_ICONS[extension] ?? "document";
}

export function folderIconKey(name: string): string {
  return FOLDER_ICONS[name.toLowerCase()] ?? "folder-base";
}

/**
 * The theme's markup is injected through a wrapper rather than onto the `svg` element:
 * Hono's JSX gives every `<svg>` a namespace child, and an element may not have both
 * children and `dangerouslySetInnerHTML`. The wrapper is the page's, the drawing is not.
 */
function Glyph(props: { name: string; icon: FileIconData; size: number }) {
  const markup =
    `<svg width="${props.size}" height="${props.size}" viewBox="${props.icon.viewBox}" ` +
    `aria-hidden="true" focusable="false">${props.icon.body}</svg>`;
  // The name is kept on the wrapper, as the design mocks keep it: it says which mark a
  // row drew without making a reader infer it from a fill colour.
  return (
    <span
      class="file-glyph"
      data-file-icon={props.name}
      dangerouslySetInnerHTML={{ __html: markup }}
    />
  );
}

export function FileIcon(props: { name: string; size?: number }) {
  const key = fileIconKey(props.name);
  return (
    <Glyph name={key} icon={FILE_ICONS[key] ?? FILE_ICONS.document!} size={props.size ?? 18} />
  );
}

export function FolderIcon(props: { name?: string; size?: number }) {
  const key = folderIconKey(props.name ?? "");
  return (
    <Glyph
      name={key}
      icon={FILE_ICONS[key] ?? FILE_ICONS["folder-base"]!}
      size={props.size ?? 18}
    />
  );
}
