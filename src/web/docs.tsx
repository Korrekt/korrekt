import { readFileSync } from "node:fs";

import type { Child } from "hono/jsx";

import { renderMarkdown } from "../lib/markdown";
import { FilterToggle } from "./pages";

/**
 * The documentation site (0063). Pages ship inside the image, so what someone reads
 * matches the version they run, and navigation is an explicit index in docs/README.md
 * rather than a convention nobody can see.
 *
 * Only `user/` and `admin/` are published. `contributor/` holds the architecture, the
 * decision records and the design contract, which are for people changing the code
 * (0064) and must not be reachable from here.
 */

const DOCS_ROOT = new URL("../../docs/", import.meta.url);

/** `user/repositories.md` — the only shape the site serves. */
const PUBLISHED_PATH = /^(user|admin)\/([a-z0-9][a-z0-9-]*)\.md$/;

const README = "README.md";

export interface NavEntry {
  area: string;
  slug: string;
  title: string;
}

export interface NavSection {
  title: string;
  entries: NavEntry[];
}

function readDoc(relative: string): string | undefined {
  try {
    return readFileSync(new URL(relative, DOCS_ROOT), "utf8");
  } catch {
    return undefined;
  }
}

/**
 * Resolves a link target written in a page (`./proposals.md`, `../admin/operations.md`)
 * against the area that page lives in. Anything outside user/ and admin/ resolves to
 * nothing, which is how a link to the decision records stops at the door.
 */
function resolveTarget(href: string, area: string): { area: string; slug: string } | undefined {
  if (!href.endsWith(".md")) return undefined;
  const parts: string[] = area === "" ? [] : [area];
  for (const segment of href.replace(/^\.\//, "").split("/")) {
    if (segment === "..") parts.pop();
    else if (segment !== "." && segment !== "") parts.push(segment);
  }
  const match = PUBLISHED_PATH.exec(parts.join("/"));
  if (!match) return undefined;
  return { area: match[1] ?? "", slug: match[2] ?? "" };
}

/** `[Title](./admin/operations.md)` → an entry, or nothing when it is not published. */
function parseEntry(line: string, area: string): NavEntry | undefined {
  const match = /^\s*-\s+\[([^\]]+)\]\(([^)]+\.md)\)/.exec(line);
  if (!match) return undefined;
  const target = resolveTarget(match[2] ?? "", area);
  if (!target) return undefined;
  return { ...target, title: match[1] ?? "" };
}

export function loadNavigation(): NavSection[] {
  const source = readDoc(README) ?? "";
  const sections: NavSection[] = [{ title: "Documentation", entries: [] }];
  for (const line of source.split("\n")) {
    const heading = /^##\s+(.+)$/.exec(line);
    if (heading) {
      sections.push({ title: (heading[1] ?? "").trim(), entries: [] });
      continue;
    }
    // The index lives at the root, so its links are written as `./user/page.md`.
    const entry = parseEntry(line, "");
    if (entry) sections[sections.length - 1]?.entries.push(entry);
  }
  return sections.filter((section) => section.entries.length > 0);
}

function rewriteLinks(html: string, area: string): string {
  return html.replace(/href="([^"]+)"/g, (whole, href: string) => {
    if (!href.endsWith(".md")) return whole;
    const target = resolveTarget(href, area);
    if (!target) return 'href="/docs"';
    return `href="/docs/${target.area}/${target.slug}"`;
  });
}

export interface RenderedDoc {
  title: string;
  html: string;
}

export function renderDoc(relative: string): RenderedDoc | undefined {
  const source = readDoc(relative);
  if (source === undefined) return undefined;
  const title = /^#\s+(.+)$/m.exec(source)?.[1]?.trim() ?? "Documentation";
  // The index lives at the root: it has no area, and treating its filename as one sent
  // every link in it to `/docs` instead of the page it named.
  const segments = relative.split("/");
  const area = segments.length > 1 ? (segments[0] ?? "") : "";
  return { title, html: rewriteLinks(renderMarkdown(source), area) };
}

function DocsNav(props: { sections: NavSection[]; current?: string }) {
  return (
    <nav class="rail" aria-label="Documentation">
      <div class="rail__group">
        <h2 class="rail__title">Documentation</h2>
        <a
          class="rail__item"
          href="/docs"
          aria-current={props.current === "/docs" ? "page" : undefined}
        >
          Overview
        </a>
      </div>
      {props.sections.map((section) => (
        <div class="rail__group">
          <h2 class="rail__title">{section.title}</h2>
          {section.entries.map((entry) => {
            const href = `/docs/${entry.area}/${entry.slug}`;
            return (
              <a
                class="rail__item"
                href={href}
                aria-current={props.current === href ? "page" : undefined}
              >
                {entry.title}
              </a>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

export function DocsPage(props: {
  sections: NavSection[];
  html: string;
  current?: string;
  children?: Child;
}) {
  return (
    <div class="desk desk--filters">
      <FilterToggle id="docs-nav" label="Contents" openLabel="Hide contents" />
      <DocsNav sections={props.sections} current={props.current} />
      <div class="desk__main">
        <article class="card docs-article">
          <div class="card__body">
            <div
              class="prose"
              // Escape-first rendering of files we ship (src/lib/markdown.ts); no user
              // input reaches this string.
              dangerouslySetInnerHTML={{ __html: props.html }}
            />
          </div>
        </article>
        {props.children}
      </div>
    </div>
  );
}

/** The published path of a page, or undefined when the site must not serve it. */
export function docPath(area: string, slug: string): string | undefined {
  const candidate = `${area}/${slug}.md`;
  return PUBLISHED_PATH.test(candidate) ? candidate : undefined;
}
