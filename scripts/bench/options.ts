import { BIG } from "./constants";

export interface Options {
  repos: number;
  issues: number;
  comments: number;
  pulls: number;
  notifications: number;
  iterations: number;
  warmup: number;
  budgetMs: number;
  maxSampleMs: number;
  only: Set<string> | undefined;
  json: boolean;
  keep: boolean;
  dir: string | undefined;
}

export function number(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`--${name} must be a non-negative integer, got ${JSON.stringify(value)}`);
  }
  return parsed;
}

export function parseArgs(argv: string[]): Options {
  const options: Options = {
    repos: 5_000,
    issues: 100_000,
    comments: 300_000,
    pulls: 10_000,
    notifications: 10_000,
    iterations: 20,
    warmup: 2,
    budgetMs: 30_000,
    maxSampleMs: 60_000,
    only: undefined,
    json: false,
    keep: false,
    dir: undefined,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    const value = () => argv[index + 1];
    switch (arg) {
      case "--repos":
        options.repos = number(value(), options.repos, "repos");
        index += 1;
        break;
      case "--issues":
        options.issues = number(value(), options.issues, "issues");
        index += 1;
        break;
      case "--comments":
        options.comments = number(value(), options.comments, "comments");
        index += 1;
        break;
      case "--pulls":
        options.pulls = number(value(), options.pulls, "pulls");
        index += 1;
        break;
      case "--notifications":
        options.notifications = number(value(), options.notifications, "notifications");
        index += 1;
        break;
      case "--iterations":
        options.iterations = number(value(), options.iterations, "iterations");
        index += 1;
        break;
      case "--warmup":
        options.warmup = number(value(), options.warmup, "warmup");
        index += 1;
        break;
      case "--budget-ms":
        options.budgetMs = number(value(), options.budgetMs, "budget-ms");
        index += 1;
        break;
      case "--max-sample-ms":
        options.maxSampleMs = number(value(), options.maxSampleMs, "max-sample-ms");
        index += 1;
        break;
      case "--only":
        options.only = new Set(
          (value() ?? "")
            .split(",")
            .map((name) => name.trim())
            .filter(Boolean),
        );
        index += 1;
        break;
      case "--dir":
        options.dir = value();
        index += 1;
        break;
      case "--json":
        options.json = true;
        break;
      case "--keep":
        options.keep = true;
        break;
      case "--help":
      case "-h":
        printHelp();
        process.exit(0);
        break;
      default:
        throw new Error(`unknown option ${JSON.stringify(arg)} (try --help)`);
    }
  }

  if (options.iterations < 1) throw new Error("--iterations must be at least 1");
  if (options.repos < 1)
    throw new Error("--repos must be at least 1 for the fixture's big repository");
  return options;
}

function printHelp(): void {
  console.log(`Korrekt volume benchmark

  bun scripts/bench.ts [options]

  --repos N           repositories in the fixture, including ${BIG} (default 5000)
  --issues N          issues in ${BIG} (default 100000)
  --comments N        comments on those issues (default 300000)
  --pulls N           pull requests in ${BIG} (default 10000)
  --notifications N   notification rows, a fifth addressed to the viewer (default 10000)
  --iterations N      samples per scenario (default 20)
  --warmup N          discarded requests before sampling (default 2)
  --budget-ms N       stop a scenario after this long, with at least 5 samples (default 30000)
  --max-sample-ms N   stop a scenario after a single sample this slow (default 60000)
  --only a,b          run only the named scenarios
  --dir PATH          seed into PATH instead of a fresh temporary directory
  --json              print the result as JSON
  --keep              keep the seeded database and print its path

  Scenarios: issue-list, issue-list-deep, issue-search, code-search, commit-search,
             notifications, repos, projection-load`);
}
