import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  NO_ACCESS,
  accessFromClaims,
  canAdminister,
  canRead,
  canWrite,
  isGroupAdmin,
  visibleGroup,
} from "../../src/policy/access";
import { createJsonlStore } from "../../src/store/store";
import {
  visibilityOf,
  type GroupRecord,
  type RepositoryMeta,
  type Visibility,
} from "../../src/store/types";

export const NOW = 1_700_000_000;
export const dirs: string[] = [];

export function store() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-access-"));
  dirs.push(dir);
  return createJsonlStore({ dataDir: dir, lock: false });
}

export async function group(
  db: ReturnType<typeof store>,
  key: string,
  extra: Partial<GroupRecord> = {},
): Promise<void> {
  await db.groups.put(
    {
      id: key,
      version: 1,
      key,
      name: key,
      description: "",
      createdAt: NOW,
      createdBy: { sub: "user-1", login: "octocat" },
      ...extra,
    },
    0,
  );
}

export async function repo(
  db: ReturnType<typeof store>,
  key: string,
  privateRepo: boolean,
): Promise<void> {
  const meta: RepositoryMeta = {
    id: key,
    key,
    description: "",
    private: privateRepo,
    archived: false,
    defaultBranch: "main",
    createdAt: NOW,
    updatedAt: NOW,
    createdBy: { sub: "user-1", login: "octocat" },
    version: 1,
  };
  await db.repositories.put(meta, 0);
}

export function cleanup(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}
