import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const design = join(root, "docs/contributor/design");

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
    const product = readFileSync(join(root, "src/web/icons.tsx"), "utf8");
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
