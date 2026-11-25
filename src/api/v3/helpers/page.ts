import { type ApiContext } from "./deps";

export interface Page {
  page: number;
  perPage: number;
}

export function pagination(c: ApiContext): Page {
  const page = Math.max(1, Math.floor(Number(c.req.query("page") ?? "1")) || 1);
  const requested = Math.floor(Number(c.req.query("per_page") ?? "30")) || 30;
  const perPage = Math.min(100, Math.max(1, requested));
  return { page, perPage };
}

export function paginate<T>(items: T[], page: Page): T[] {
  const start = (page.page - 1) * page.perPage;
  return items.slice(start, start + page.perPage);
}

/** `Link` pagination, which is how `gh` follows a list. */
export function setLink(c: ApiContext, total: number, page: Page): void {
  const links: string[] = [];
  const url = new URL(c.req.url);

  const link = (target: number, rel: string): string => {
    const next = new URL(url);
    next.searchParams.set("page", String(target));
    next.searchParams.set("per_page", String(page.perPage));
    return `<${next.toString()}>; rel="${rel}"`;
  };

  const last = Math.max(1, Math.ceil(total / page.perPage));
  if (page.page < last) links.push(link(page.page + 1, "next"), link(last, "last"));
  if (page.page > 1) links.push(link(1, "first"), link(page.page - 1, "prev"));

  if (links.length > 0) c.header("Link", links.join(", "));
}
