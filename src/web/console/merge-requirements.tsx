import { THREADS_REQUIREMENT } from "../../policy/merge";
import { Icon, type IconName } from "../icons";
import type { RequirementRow } from "../pages";

/** Who a requirement accepts an approval from, in the words the merge gate uses (0030). */
function approverWords(
  requirement: RequirementRow,
  teams?: Array<{ id: string; name: string }>,
): string {
  const approvers = requirement.approvers ?? [];
  if (approvers.length === 0) return "any signed-in reviewer";
  return approvers
    .map((approver) => {
      if (approver.kind !== "team") return `@${approver.subject}`;
      const name = teams?.find((team) => team.id === approver.subject)?.name;
      return `the ${name ?? approver.subject} team`;
    })
    .join(", ");
}

/**
 * What the requirement counts, in its own noun: approvals everywhere but the conversation
 * requirement (0102), which counts threads and has no approval to give.
 */
function counted(requirement: RequirementRow): string {
  if (requirement.key === THREADS_REQUIREMENT) {
    if (requirement.need === 0) return "no review threads";
    return `${requirement.have} of ${requirement.need} thread${
      requirement.need === 1 ? "" : "s"
    } resolved`;
  }
  return `${requirement.have} of ${requirement.need} ${
    requirement.need === 1 ? "approval" : "approvals"
  }`;
}

function requirementMarkGlyph(satisfied: boolean): IconName {
  return satisfied ? "check" : "circle-dot";
}

/**
 * The merge gate's requirements, one line each. The old page gave every requirement four
 * lines (count, who may approve, who did); the pane keeps the mark, the name, the count
 * and — while it is unmet — who can answer it, because that is the only line a reader
 * acts on. Who already approved is in the conversation above.
 */
export function MergeRequirements(props: {
  requirements: RequirementRow[];
  teams?: Array<{ id: string; name: string }>;
}) {
  return (
    <ul class="requirement-list" style="margin: 0">
      {props.requirements.map((requirement) => (
        <li class={requirement.satisfied ? "requirement met" : "requirement"}>
          <span class="visually-hidden">
            {requirement.satisfied
              ? "met: "
              : requirement.optional
                ? "optional, not met: "
                : "not met: "}
          </span>
          <span aria-hidden="true" class="requirement__mark">
            <Icon name={requirementMarkGlyph(requirement.satisfied)} size={16} />
          </span>
          <div>
            <div>
              {requirement.label}
              {requirement.path ? (
                <>
                  {" "}
                  <code>{requirement.path}</code>
                </>
              ) : null}
              {requirement.optional ? <span class="pill">Optional</span> : null}
              {!requirement.satisfied ? <span class="pill">Unmet</span> : null}
            </div>
            <div class="muted">
              {counted(requirement)}
              {(requirement.satisfiedBy ?? []).length > 0
                ? ` · ${(requirement.satisfiedBy ?? []).map((login) => `@${login}`).join(", ")}`
                : ""}
              {(requirement.approvers ?? []).length > 0 || requirement.kind === "floor"
                ? ` · can approve: ${approverWords(requirement, props.teams)}`
                : ""}
              {requirement.optional && !requirement.satisfied ? " · does not block" : ""}
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}
