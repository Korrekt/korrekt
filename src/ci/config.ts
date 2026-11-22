/**
 * `.korrekt/ci.yml` (D39).
 *
 * The config is deliberately small and closed: every key is known here, and an unknown one
 * is refused **by name** rather than ignored. A pipeline that silently skips a step because
 * of a typo is worse than one that refuses to start, because the green check lies.
 *
 * YAML comes from `Bun.YAML.parse`, so there is no dependency to add and no second parser
 * to keep in step.
 */

export interface PipelineStep {
  /** Shell command; `run` and `name` are the only step keys in this version. */
  run: string;
  name?: string;
}

export interface PipelineJob {
  id: string;
  image: string;
  steps: PipelineStep[];
  env: Record<string, string>;
  needs: string[];
  timeoutSeconds: number;
  artifacts: string[];
}

export type PipelineEvent = "push" | "pull_request" | "workflow_dispatch";

/**
 * The commit a run of a pipeline builds.
 *
 * A push builds the commit that was pushed. A pull request builds the **proposed head** —
 * the commit the reviewer is reading, and the commit the merge would take — because a check
 * about the base tip is a green mark for code the pull request does not contain, and so
 * gates nothing (D38).
 */
export type BuildTarget = "pushed-commit" | "head" | "named-ref";

export const BUILD_TARGETS: Record<PipelineEvent, BuildTarget> = {
  push: "pushed-commit",
  pull_request: "head",
  workflow_dispatch: "named-ref",
};

export interface Pipeline {
  /** Events this pipeline runs on; kept as data so a trigger can be checked later. */
  events: PipelineEvent[];
  jobs: PipelineJob[];
  /**
   * What each declared event builds, resolved at parse time so nothing downstream has to
   * re-derive it and a trigger cannot quietly build the wrong commit. Optional only because
   * a hand-built pipeline — a test fixture — should not have to restate a constant;
   * `parsePipeline` always fills it.
   */
  builds?: Partial<Record<PipelineEvent, BuildTarget>>;
}

export type ParseResult = { ok: true; pipeline: Pipeline } | { ok: false; errors: string[] };

const DEFAULT_IMAGE = "alpine:3.20";
const DEFAULT_TIMEOUT = 900;
const JOB_KEYS = new Set(["image", "steps", "env", "needs", "timeout", "artifacts"]);
const STEP_KEYS = new Set(["run", "name"]);
const EVENT_KEYS = new Set(["push", "pull_request", "workflow_dispatch"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parsePipeline(source: string): ParseResult {
  const errors: string[] = [];

  let document: unknown;
  try {
    document = Bun.YAML.parse(source);
  } catch (error) {
    return {
      ok: false,
      errors: [`the config is not valid YAML: ${(error as Error).message}`],
    };
  }
  if (!isRecord(document)) {
    return { ok: false, errors: ["the config must be a mapping"] };
  }

  for (const key of Object.keys(document)) {
    if (key !== "on" && key !== "jobs") errors.push(`unknown top-level key “${key}”`);
  }

  const events: PipelineEvent[] = [];
  // One validation for all three spellings of `on:` — a name, a list or a mapping — because
  // an event that is not one of the three is refused by name whichever way it was written,
  // and a list silently skipping a typo would accept a pipeline that never runs.
  const addEvent = (name: string) => {
    if (!EVENT_KEYS.has(name)) {
      errors.push(`unknown event “${name}” (expected push, pull_request or workflow_dispatch)`);
      return;
    }
    if (!events.includes(name as PipelineEvent)) events.push(name as PipelineEvent);
  };

  const on = document.on;
  if (typeof on === "string") {
    addEvent(on);
  } else if (Array.isArray(on)) {
    for (const entry of on) {
      if (typeof entry !== "string")
        errors.push("“on” must be an event name, a list, or a mapping");
      else addEvent(entry);
    }
  } else if (isRecord(on)) {
    for (const key of Object.keys(on)) addEvent(key);
  } else if (on !== undefined) {
    errors.push("“on” must be an event name, a list, or a mapping");
  }
  if (events.length === 0) events.push("push");

  const builds: Partial<Record<PipelineEvent, BuildTarget>> = {};
  for (const event of events) builds[event] = BUILD_TARGETS[event];

  const jobs: PipelineJob[] = [];
  const rawJobs = document.jobs;
  if (!isRecord(rawJobs) || Object.keys(rawJobs).length === 0) {
    errors.push("“jobs” must be a non-empty mapping");
  } else {
    for (const [id, rawJob] of Object.entries(rawJobs)) {
      if (!isRecord(rawJob)) {
        errors.push(`job “${id}” must be a mapping`);
        continue;
      }
      for (const key of Object.keys(rawJob)) {
        if (!JOB_KEYS.has(key)) errors.push(`job “${id}” has an unknown key “${key}”`);
      }

      const steps: PipelineStep[] = [];
      if (!Array.isArray(rawJob.steps) || rawJob.steps.length === 0) {
        errors.push(`job “${id}” needs at least one step`);
      } else {
        for (const [index, rawStep] of rawJob.steps.entries()) {
          if (typeof rawStep === "string") {
            steps.push({ run: rawStep });
            continue;
          }
          if (!isRecord(rawStep)) {
            errors.push(`job “${id}” step ${index + 1} must be a command or a mapping`);
            continue;
          }
          for (const key of Object.keys(rawStep)) {
            if (!STEP_KEYS.has(key)) {
              errors.push(`job “${id}” step ${index + 1} has an unknown key “${key}”`);
            }
          }
          if (typeof rawStep.run !== "string" || rawStep.run.trim() === "") {
            errors.push(`job “${id}” step ${index + 1} needs a “run” command`);
            continue;
          }
          steps.push({
            run: rawStep.run,
            ...(typeof rawStep.name === "string" ? { name: rawStep.name } : {}),
          });
        }
      }

      const env: Record<string, string> = {};
      if (rawJob.env !== undefined) {
        if (!isRecord(rawJob.env)) {
          errors.push(`job “${id}” env must be a mapping`);
        } else {
          for (const [name, value] of Object.entries(rawJob.env)) {
            if (
              typeof value !== "string" &&
              typeof value !== "number" &&
              typeof value !== "boolean"
            ) {
              errors.push(`job “${id}” env “${name}” must be a scalar`);
              continue;
            }
            env[name] = String(value);
          }
        }
      }

      const needs: string[] = [];
      if (rawJob.needs !== undefined) {
        const list = Array.isArray(rawJob.needs) ? rawJob.needs : [rawJob.needs];
        for (const entry of list) {
          if (typeof entry !== "string") {
            errors.push(`job “${id}” needs must name jobs`);
            continue;
          }
          needs.push(entry);
        }
      }

      const artifacts: string[] = [];
      if (rawJob.artifacts !== undefined) {
        const list = Array.isArray(rawJob.artifacts) ? rawJob.artifacts : [rawJob.artifacts];
        for (const entry of list) {
          if (typeof entry !== "string") {
            errors.push(`job “${id}” artifacts must be paths`);
            continue;
          }
          artifacts.push(entry);
        }
      }

      let timeoutSeconds = DEFAULT_TIMEOUT;
      if (rawJob.timeout !== undefined) {
        const value = Number(rawJob.timeout);
        if (!Number.isFinite(value) || value <= 0 || value > 6 * 60 * 60) {
          errors.push(`job “${id}” timeout must be a positive number of seconds (at most 6 hours)`);
        } else {
          timeoutSeconds = Math.floor(value);
        }
      }

      jobs.push({
        id,
        image:
          typeof rawJob.image === "string" && rawJob.image.trim() !== ""
            ? rawJob.image.trim()
            : DEFAULT_IMAGE,
        steps,
        env,
        needs,
        timeoutSeconds,
        artifacts,
      });
    }

    // A dependency on a job that does not exist would never resolve, so it is a config error.
    const ids = new Set(jobs.map((job) => job.id));
    for (const job of jobs) {
      for (const need of job.needs) {
        if (!ids.has(need)) errors.push(`job “${job.id}” needs unknown job “${need}”`);
      }
    }
    if (hasCycle(jobs)) errors.push("the jobs form a cycle");
  }

  return errors.length > 0
    ? { ok: false, errors }
    : { ok: true, pipeline: { events, jobs, builds } };
}

function hasCycle(jobs: PipelineJob[]): boolean {
  const byId = new Map(jobs.map((job) => [job.id, job]));
  const state = new Map<string, "visiting" | "done">();

  const visit = (id: string): boolean => {
    const current = state.get(id);
    if (current === "done") return false;
    if (current === "visiting") return true;
    state.set(id, "visiting");
    for (const need of byId.get(id)?.needs ?? []) {
      if (byId.has(need) && visit(need)) return true;
    }
    state.set(id, "done");
    return false;
  };

  return jobs.some((job) => visit(job.id));
}

/** Jobs whose `needs` are satisfied, in declaration order — the runner's work list. */
export function readyJobs(pipeline: Pipeline, done: Set<string>): PipelineJob[] {
  return pipeline.jobs.filter(
    (job) => !done.has(job.id) && job.needs.every((need) => done.has(need)),
  );
}
