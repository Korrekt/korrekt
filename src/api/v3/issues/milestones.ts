import type { MilestoneRecord } from "../../../store/types";
import { apiUrl, htmlUrl, iso, nodeId, numericId, userJson, type ApiDeps } from "../helpers";

import { type IssueListCache } from "./json";

/**
 * Open and closed issues for one milestone. A count in the store, not a read of the whole
 * issue collection: a page of a hundred rows must not cost a hundred scans (performance.md).
 */
export interface MilestoneCounts {
  open: number;
  closed: number;
}

export async function milestoneCounts(
  deps: ApiDeps,
  key: string,
  number: number,
  cache?: IssueListCache,
): Promise<MilestoneCounts> {
  const issues = deps.store.repo(key).issues;
  const count = issues.count?.bind(issues);
  const read = async (): Promise<MilestoneCounts> => {
    if (!count) {
      const assigned = (await issues.list()).filter((issue) => issue.milestone === number);
      return {
        open: assigned.filter((issue) => issue.state === "open").length,
        closed: assigned.filter((issue) => issue.state === "closed").length,
      };
    }
    const [open, closed] = await Promise.all([
      count({ milestone: number, state: "open" }),
      count({ milestone: number, state: "closed" }),
    ]);
    return { open, closed };
  };

  if (!cache) return read();
  // One read per milestone on the page: the same milestone repeats across rows.
  cache.milestoneCounts ??= new Map();
  let pending = cache.milestoneCounts.get(number);
  if (!pending) {
    pending = read();
    cache.milestoneCounts.set(number, pending);
  }
  return pending;
}

export async function milestoneJson(
  deps: ApiDeps,
  key: string,
  milestone: MilestoneRecord,
  cache?: IssueListCache,
): Promise<Record<string, unknown>> {
  const counts = await milestoneCounts(deps, key, milestone.number, cache);

  return {
    url: apiUrl(deps, `/repos/${key}/milestones/${milestone.number}`),
    html_url: htmlUrl(deps, `/${key}/milestone/${milestone.number}`),
    labels_url: apiUrl(deps, `/repos/${key}/milestones/${milestone.number}/labels`),
    id: numericId(`milestone:${key}:${milestone.number}`),
    node_id: nodeId("Milestone", `${key}#${milestone.number}`),
    number: milestone.number,
    title: milestone.title,
    description: milestone.description || null,
    creator: milestone.creator ? await userJson(deps, milestone.creator.login) : null,
    open_issues: counts.open,
    closed_issues: counts.closed,
    state: milestone.state,
    created_at: iso(milestone.createdAt),
    updated_at: iso(milestone.updatedAt),
    due_on: milestone.dueOn ? iso(milestone.dueOn) : null,
    closed_at: milestone.state === "closed" ? iso(milestone.updatedAt) : null,
  };
}
