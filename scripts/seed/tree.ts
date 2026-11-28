/** Repository, tree, branches, metadata and pulls for the demo. */

import { ApiError, createApi, encodePath, isNotFound, type Api } from "./api";
import { HOOK_RETRIES, METRICS, OBJECT_HEALTH, PACK, REFLOG, REFS_UI } from "./branches";
import { FILES } from "./files";
import { LABELS, MILESTONES } from "./metadata";

export interface CreatedRepository {
  full_name: string;
  default_branch: string;
}

export async function resetRepository(api: Api, full: string): Promise<void> {
  try {
    await api.request(`/repos/${full}`, { method: "DELETE" });
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
}

export async function createRepository(
  api: Api,
  name: string,
  description: string,
): Promise<CreatedRepository> {
  return api.request<CreatedRepository>("/user/repos", {
    method: "POST",
    body: JSON.stringify({ name, description, auto_init: true, visibility: "public" }),
  });
}

async function currentMain(api: Api, full: string): Promise<string> {
  const ref = await api.request<{ object: { sha: string } }>(`/repos/${full}/git/ref/heads/main`);
  return ref.object.sha;
}

async function createBranch(api: Api, full: string, name: string, sha: string): Promise<void> {
  await api.request(`/repos/${full}/git/refs`, {
    method: "POST",
    body: JSON.stringify({ ref: `refs/heads/${name}`, sha }),
  });
}

async function contentsSha(
  api: Api,
  full: string,
  branch: string,
  path: string,
): Promise<string | undefined> {
  try {
    const found = await api.request<{ sha?: string }>(
      `/repos/${full}/contents/${encodePath(path)}?ref=${encodeURIComponent(branch)}`,
    );
    return found.sha;
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

async function putFile(
  api: Api,
  full: string,
  branch: string,
  path: string,
  content: string,
  message: string,
): Promise<void> {
  const sha = await contentsSha(api, full, branch, path);
  await api.request(`/repos/${full}/contents/${encodePath(path)}`, {
    method: "PUT",
    body: JSON.stringify({
      message,
      content: Buffer.from(content).toString("base64"),
      branch,
      ...(sha ? { sha } : {}),
    }),
  });
}

async function appendToFile(
  api: Api,
  full: string,
  branch: string,
  path: string,
  suffix: string,
  message: string,
): Promise<void> {
  const found = await api.request<{ content: string }>(
    `/repos/${full}/contents/${encodePath(path)}?ref=${encodeURIComponent(branch)}`,
  );
  const current = new TextDecoder().decode(
    Uint8Array.fromBase64(found.content.replace(/\s+/g, "")),
  );
  await putFile(api, full, branch, path, current + suffix, message);
}

/** Commit the reference tree on one branch and land it through a pull request. */
export async function seedTree(api: Api, full: string): Promise<number> {
  const branch = "seed/reference-tree";
  await createBranch(api, full, branch, await currentMain(api, full));
  for (const [path, content] of Object.entries(FILES)) {
    await putFile(api, full, branch, path, content, `Add ${path}`);
  }
  const pull = await api.request<{ number: number }>(`/repos/${full}/pulls`, {
    method: "POST",
    body: JSON.stringify({
      title: "Add the reference deployment tree",
      head: branch,
      base: "main",
      body: "The tree this deployment is pinned to: compose, hooks, policy, docs and tests.",
    }),
  });
  await api.request(`/repos/${full}/pulls/${pull.number}/merge`, {
    method: "PUT",
    body: JSON.stringify({ merge_method: "squash", commit_title: "Add the reference tree" }),
  });
  return pull.number;
}

export async function seedBranches(api: Api, full: string): Promise<void> {
  const main = await currentMain(api, full);
  const names = [
    "chore/ci-cache",
    "docs/deployment",
    "docs/security-model",
    "feat/hook-retries",
    "feat/metrics",
    "feat/object-health",
    "feat/pack-negotiation",
    "feat/reflog-compaction",
    "feat/refs-ui",
    "feature/hook-signatures",
  ];
  for (const name of names) await createBranch(api, full, name, main);

  await putFile(
    api,
    full,
    "feat/hook-retries",
    "src/hooks.ts",
    HOOK_RETRIES,
    "Retry hook work with a bounded backoff",
  );
  await putFile(api, full, "feat/metrics", "src/metrics.ts", METRICS, "Record hook latency");
  await putFile(
    api,
    full,
    "feat/object-health",
    "src/health.ts",
    OBJECT_HEALTH,
    "Read the bucket from the readiness probe",
  );
  await putFile(
    api,
    full,
    "feat/pack-negotiation",
    "src/pack.ts",
    PACK,
    "Answer an ACK when the client has no haves",
  );
  await putFile(
    api,
    full,
    "feat/reflog-compaction",
    "src/reflog.ts",
    REFLOG,
    "Keep the first parent through compaction",
  );
  await putFile(api, full, "feat/refs-ui", "src/refs.ts", REFS_UI, "Group refs for the refs page");
  await appendToFile(
    api,
    full,
    "docs/deployment",
    "docs/deployment.md",
    "\n## The readiness probe\n\nThe app reads one object before it advertises readiness. A replica that cannot read the bucket is not sent traffic.\n",
    "Describe the readiness probe",
  );
  await appendToFile(
    api,
    full,
    "chore/ci-cache",
    ".github/workflows/ci.yml",
    "\n      - uses: actions/cache@v4\n        with:\n          path: ~/.bun/install/cache\n          key: bun-${{ hashFiles('bun.lock') }}\n",
    "Cache the Bun install",
  );
  await appendToFile(
    api,
    full,
    "docs/security-model",
    "docs/security-model.md",
    "\n## What the store sees\n\nSession ids, token hashes and provider secrets. Protecting the store is protecting all three.\n",
    "Describe what the store holds",
  );
}

export interface SeedPull {
  title: string;
  body: string;
  head: string;
  base: string;
}

const PULLS: SeedPull[] = [
  {
    title: "Retry hook deliveries with a bounded backoff",
    body: "Three attempts, capped at 400 ms, then the request fails closed. The hook window is unchanged.",
    head: "feat/hook-retries",
    base: "main",
  },
  {
    title: "Probe the object store from /readyz",
    body: "Read one known object before advertising readiness. A replica that cannot serve a download is not sent traffic.",
    head: "feat/object-health",
    base: "main",
  },
  {
    title: "Document the production shape",
    body: "The pin, the backup split and the readiness probe, in the place an operator looks.",
    head: "docs/deployment",
    base: "main",
  },
  {
    title: "Answer an ACK when the client sends no haves",
    body: "A clone from an empty cache is legal. The server still has to answer.",
    head: "feat/pack-negotiation",
    base: "main",
  },
];

export async function createPulls(api: Api, full: string): Promise<number[]> {
  const numbers: number[] = [];
  for (const pull of PULLS) {
    const created = await api.request<{ number: number }>(`/repos/${full}/pulls`, {
      method: "POST",
      body: JSON.stringify(pull),
    });
    numbers.push(created.number);
  }
  return numbers;
}

export async function createLabels(api: Api, full: string): Promise<void> {
  for (const label of LABELS) {
    try {
      await api.request(`/repos/${full}/labels`, { method: "POST", body: JSON.stringify(label) });
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 422)) throw error;
    }
  }
}

export async function createMilestones(api: Api, full: string): Promise<number[]> {
  const numbers: number[] = [];
  for (const milestone of MILESTONES) {
    const created = await api.request<{ number: number }>(`/repos/${full}/milestones`, {
      method: "POST",
      body: JSON.stringify({
        title: milestone.title,
        description: milestone.description,
        due_on: milestone.dueOn,
      }),
    });
    numbers.push(created.number);
  }
  return numbers;
}
