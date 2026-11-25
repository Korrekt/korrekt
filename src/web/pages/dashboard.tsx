import { Icon } from "../icons";
import type { Child } from "hono/jsx";
import { LabelChip } from "./labels";
import { Empty } from "./markdown";
import { PageHeader } from "./page-layout";
import { RelativeTime } from "./time";

export interface DashboardItem {
  repo: string;
  number: number;
  title: string;
  state: string;
  kind: "issue" | "pull";
  labels: Array<{ name: string; color: string }>;
  updatedAt: number;
}

/**
 * Your issues, or your pull requests, across every repository you can read.
 *
 * GitHub splits this into several pages; one page with tabs answers the same question and
 * keeps the counts visible, which is the part people actually use.
 */
export function DashboardPage(props: {
  kind: "issues" | "pulls";
  tabs: Array<{ id: string; label: string; count: number }>;
  active: string;
  state: string;
  items: DashboardItem[];
  viewer: string | null;
  /** The filter form belongs in the title row, not above it. */
  filter?: Child;
}) {
  const noun = props.kind === "issues" ? "issue" : "pull request";
  const href = (view: string, state: string) => {
    const query = new URLSearchParams({ view });
    if (state !== "open") query.set("state", state);
    return `/${props.kind}?${query.toString()}`;
  };

  return (
    <>
      <PageHeader
        title={props.kind === "issues" ? "Your issues" : "Your pull requests"}
        description={`${noun[0]!.toUpperCase()}${noun.slice(1)}s across every repository you can read.`}
        actions={props.filter}
      />

      <nav class="subtabs" aria-label="Views">
        {props.tabs.map((tab) => (
          <a
            class="subtab"
            href={href(tab.id, props.state)}
            aria-current={tab.id === props.active ? "page" : undefined}
          >
            {tab.label}
            <span class="pill pill--plain num">{tab.count}</span>
          </a>
        ))}
      </nav>

      <div class="cluster">
        <div class="seg" role="group" aria-label="Filter by state">
          <a
            href={href(props.active, "open")}
            aria-current={props.state === "open" ? "true" : undefined}
          >
            Open
          </a>
          <a
            href={href(props.active, "closed")}
            aria-current={props.state === "closed" ? "true" : undefined}
          >
            Closed
          </a>
        </div>
      </div>

      {props.items.length === 0 ? (
        <Empty>
          <p>Nothing here.</p>
          <p class="muted">
            {props.active === "assigned"
              ? `You have no ${props.state} ${noun}s assigned.`
              : props.active === "created"
                ? `You have not opened a ${props.state} ${noun} yet.`
                : props.active === "review"
                  ? "No review is waiting on you."
                  : `Nobody has mentioned you in a ${props.state} ${noun}.`}
          </p>
        </Empty>
      ) : (
        <section class="card">
          <div class="card__body card__body--tight">
            <div class="table-scroll">
              <table class="table">
                <caption class="visually-hidden">
                  {props.state} {noun}s, {props.active}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">
                      <span class="visually-hidden">State</span>
                    </th>
                    <th scope="col">{props.kind === "issues" ? "Issue" : "Pull request"}</th>
                    <th scope="col" class="col-repo">
                      Repository
                    </th>
                    <th scope="col" class="col-updated">
                      Updated
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {props.items.map((item) => (
                    <tr>
                      <td class="col-state">
                        <span
                          class={`state ${
                            item.state === "open"
                              ? "state--open"
                              : item.state === "merged"
                                ? "state--merged"
                                : "state--shut"
                          }`}
                        >
                          <span aria-hidden="true">
                            <Icon
                              name={
                                item.state === "open"
                                  ? "open"
                                  : item.state === "merged"
                                    ? "merged"
                                    : "shut"
                              }
                              size={18}
                            />
                          </span>
                          <span class="visually-hidden">{item.state}</span>
                        </span>
                      </td>
                      <td class="col-issue">
                        <a
                          class="list__title"
                          href={`/${item.repo}/${item.kind === "issue" ? "issues" : "pull"}/${item.number}`}
                        >
                          {item.title}
                        </a>
                        <span class="num muted">#{item.number}</span>
                        <div class="issue-labels">
                          {item.labels.map((label) => (
                            <LabelChip name={label.name} color={label.color} />
                          ))}
                        </div>
                      </td>
                      <td class="col-repo">{item.repo}</td>
                      <td class="col-updated">
                        {/* Store timestamps are seconds; the component formats milliseconds. */}
                        <RelativeTime value={item.updatedAt * 1000} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}
    </>
  );
}
