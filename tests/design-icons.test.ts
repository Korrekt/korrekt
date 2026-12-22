import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const design = join(root, "docs/contributor/design");

/** A product mirror may be one module or a directory of them; read whichever it is. */
function readProduct(dir: string): string {
  return [...new Bun.Glob("**/*.{ts,tsx}").scanSync({ cwd: dir })]
    .sort()
    .map((file) => readFileSync(join(dir, file), "utf8"))
    .join("\n");
}

interface IconLibrary {
  names: string[];
  aliases: Record<string, string>;
  groups: Record<string, string[]>;
  has(name: string): boolean;
  body(name: string): string;
}

const sandbox: { KorrektIcons?: IconLibrary } = {};
new Function("window", readFileSync(join(design, "icons.js"), "utf8"))(sandbox);
const library = sandbox.KorrektIcons!;

function pathData(markup: string): string[] {
  return [...markup.matchAll(/d="([^"]+)"/g)].map((match) => match[1]!);
}

describe("the design icon library", () => {
  test("every mock icon resolves through the library", () => {
    const files = new Bun.Glob("mocks/**/*.html").scanSync({ cwd: design });
    const missing: string[] = [];
    for (const file of files) {
      const markup = readFileSync(join(design, file), "utf8");
      for (const match of markup.matchAll(/data-icon="([^"]+)"/g)) {
        if (!library.has(match[1]!)) missing.push(`${file}: ${match[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });

  test("every group is complete and no icon appears twice", () => {
    const grouped = Object.values(library.groups).flat();
    expect(new Set(grouped).size).toBe(grouped.length);
    expect(grouped.sort()).toEqual([...library.names].sort());
  });

  test("every alias points at a real icon", () => {
    for (const [alias, target] of Object.entries(library.aliases)) {
      expect(library.has(alias)).toBe(true);
      expect(library.has(target)).toBe(true);
    }
  });

  test("the product mirror draws only paths from the library", () => {
    const product = readProduct(join(root, "src/web/icons"));
    const known = new Set<string>();
    for (const name of library.names) {
      for (const d of pathData(library.body(name))) known.add(d);
    }
    const stale = pathData(product).filter((d) => !known.has(d));
    expect(stale).toEqual([]);
    expect(product).toContain('stroke-width="2"');
    expect(product).not.toContain('stroke-width="1.8"');
  });

  test("the licence ships with the library", () => {
    const licence = readFileSync(join(design, "LUCIDE-LICENSE.txt"), "utf8");
    expect(licence).toContain("ISC License");
    expect(licence).toContain("Lucide");
  });
});

interface FileLibrary {
  names: string[];
  has(name: string): boolean;
  body(name: string): string;
  viewBox(name: string): string;
}

const fileSandbox: { KorrektFileIcons?: FileLibrary } = {};
new Function("window", readFileSync(join(design, "file-icons.js"), "utf8"))(fileSandbox);
const fileLibrary = fileSandbox.KorrektFileIcons!;

describe("the design file icon library", () => {
  test("every mock file icon resolves through the library", () => {
    const files = new Bun.Glob("mocks/**/*.html").scanSync({ cwd: design });
    const missing: string[] = [];
    for (const file of files) {
      const markup = readFileSync(join(design, file), "utf8");
      for (const match of markup.matchAll(/data-file-icon="([^"]+)"/g)) {
        if (!fileLibrary.has(match[1]!)) missing.push(`${file}: ${match[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });

  test("the product mirror draws only the theme's paths", () => {
    const product = readProduct(join(root, "src/web/file-icons"));
    const known = new Set<string>();
    for (const name of fileLibrary.names) {
      for (const d of pathData(fileLibrary.body(name))) known.add(d);
    }
    const stale = pathData(product).filter((d) => !known.has(d));
    expect(stale).toEqual([]);
    // The colours travel with the drawing, so the mirror must not have grown a palette.
    expect(product).toMatch(/fill=\\?"#/);
  });

  test("every name, extension and folder the product maps has a drawing", async () => {
    const { FILE_ICONS } = await import("../src/web/file-icons");
    const mapping = await import("../src/web/file-icon");
    const tables = {
      "file name": mapping.FILE_NAME_ICONS,
      extension: mapping.FILE_EXTENSION_ICONS,
      folder: mapping.FOLDER_ICONS,
    };
    const broken: string[] = [];
    for (const [table, icons] of Object.entries(tables)) {
      for (const [key, icon] of Object.entries(icons)) {
        if (!FILE_ICONS[icon]) broken.push(`${table} ${key} → ${icon}`);
      }
    }
    expect(broken).toEqual([]);
    expect(mapping.fileIconKey("README.md")).toBe("readme");
    expect(mapping.fileIconKey("tsconfig.json")).toBe("tsconfig");
    expect(mapping.fileIconKey("src/server.ts")).toBe("typescript");
    expect(mapping.fileIconKey("README")).toBe("readme");
    expect(mapping.fileIconKey("notes.unknown")).toBe("document");
    expect(mapping.folderIconKey("src")).toBe("folder-src");
    expect(mapping.folderIconKey("anything")).toBe("folder-base");
  });

  test("a name that is also an object property still gets a drawing", async () => {
    // A `Record` lookup answers for `Object.prototype`'s own names, so a file called
    // `constructor` found a function where an icon name belongs and the row failed to
    // render at all.
    const mapping = await import("../src/web/file-icon");
    const { jsx } = await import("hono/jsx");
    const { FileIcon, FolderIcon } = mapping;
    for (const name of ["constructor", "__proto__", "toString", "a.constructor"]) {
      expect(mapping.fileIconKey(name)).toBe("document");
    }
    expect(mapping.folderIconKey("constructor")).toBe("folder-base");
    expect(String(jsx(FileIcon, { name: "constructor" }))).toContain('data-file-icon="document"');
    expect(String(jsx(FolderIcon, { name: "constructor" }))).toContain(
      'data-file-icon="folder-base"',
    );
  });

  test("the licence ships with the library", () => {
    const licence = readFileSync(join(design, "MATERIAL-ICON-THEME-LICENSE.txt"), "utf8");
    expect(licence).toContain("MIT License");
    expect(licence).toContain("Material Extensions");
  });
});
