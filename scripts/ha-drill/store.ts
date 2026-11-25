import { DrillFailure, current } from "./config";
import { containerId, containerIp, must, waitFor } from "./docker";
import { request } from "./http";

// ── store ────────────────────────────────────────────────────────────────────

interface StoreStatus {
  store?: {
    open?: boolean;
    leader?: { node_id?: string };
    nodes?: Array<{ id: string }>;
  };
}

/** The cluster's address from the host: the proxy container, store site only. */
let storeBase: string | undefined;

export async function storeAddress(): Promise<string> {
  storeBase ??= `http://${await containerIp("proxy")}:4001`;
  return storeBase;
}

export async function readStoreStatus(base: string): Promise<StoreStatus | undefined> {
  try {
    const answer = await request<StoreStatus>(`${base}/status`, { timeoutMs: 5_000 });
    return answer.status === 200 ? answer.body : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reads the leader from `/status`. Every node reports the same `store.leader`, so the
 * answer does not depend on which node the proxy picked.
 */
export async function storeLeader(base: string): Promise<string> {
  const status = await readStoreStatus(base);
  const nodeId = status?.store?.leader?.node_id;
  if (!nodeId) {
    throw new DrillFailure(current, `${base}/status named no leader`);
  }
  return nodeId;
}

/** `rqlite-3` for node id 3: the compose service is the unit the drill can kill. */
export function storeService(nodeId: string): string {
  return `rqlite-${nodeId}`;
}

/**
 * Kills a store node without letting Docker put it back. A graceful stop lets the node
 * hand over leadership first, which tests the hand-off but not the loss; SIGKILL is the
 * failure the cluster has to elect its way out of.
 */
export async function killStoreNode(service: string): Promise<string> {
  const id = await containerId(service);
  await must(["update", "--restart=no", id]);
  await must(["kill", id]);
  await waitFor(
    `${service} to stop`,
    async () => (await must(["inspect", "-f", "{{.State.Running}}", id])) !== "true",
    10_000,
    100,
  );
  return id;
}

/** Starts the killed container again and waits until it is a working follower. */
export async function restartStoreNode(id: string, service: string): Promise<string> {
  await must(["start", id]);
  await waitFor(
    `${service} to rejoin the cluster`,
    async () => {
      try {
        const status = await readStoreStatus(`http://${await containerIp(service)}:4001`);
        return status?.store?.open === true && Boolean(status.store.leader?.node_id);
      } catch {
        return false;
      }
    },
    60_000,
    250,
  );
  return service;
}

/** Polls until a leader other than `previous` is reported, and how long it took. */
export async function waitForNewLeader(
  base: string,
  previous: string,
  timeoutMs: number,
): Promise<{ nodeId: string; elapsedMs: number }> {
  const began = performance.now();
  let found: string | undefined;
  await waitFor(
    `the store to elect a leader other than node ${previous}`,
    async () => {
      const status = await readStoreStatus(base);
      const leader = status?.store?.leader?.node_id;
      if (leader && leader !== previous) {
        found = leader;
        return true;
      }
      return false;
    },
    timeoutMs,
    100,
  );
  return { nodeId: found as string, elapsedMs: performance.now() - began };
}

export async function waitForLeader(base: string): Promise<void> {
  await waitFor(
    `rqlite at ${base} to elect a leader`,
    async () => {
      try {
        const answer = await fetch(`${base}/db/execute`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify([["CREATE TABLE IF NOT EXISTS drill_probe (id INTEGER)"]]),
          signal: AbortSignal.timeout(3_000),
        });
        const body = (await answer.json()) as {
          results?: Array<{ error?: string }>;
          error?: string;
        };
        // An empty result list is `{"results":[],"error":"store not open"}` or a node that
        // is still electing. Only a statement that actually ran means the store is ready.
        return (
          answer.ok &&
          body.error === undefined &&
          Array.isArray(body.results) &&
          body.results.length === 1 &&
          body.results[0]?.error === undefined
        );
      } catch {
        return false;
      }
    },
    90_000,
    500,
  );
}
