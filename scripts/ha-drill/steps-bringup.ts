import { APP_SERVICES, COMPOSE, DrillFailure, PROXY, current } from "./config";
import { containerId, must, waitFor } from "./docker";
import { expectStatus, request } from "./http";
import { readStoreStatus, storeAddress } from "./store";

// ── steps ────────────────────────────────────────────────────────────────────

export async function bringUp(): Promise<string> {
  // Build every run unless the caller knows the image is current. The replicas mount
  // src/docs/scripts, but a one-off container below runs the image's own copy of the
  // scripts — and a stale image there checks an older binary against a newer snapshot,
  // which is exactly the failure a drill must not have. Docker's layer cache makes the
  // no-change case a few seconds; `KORREKT_HA_NO_BUILD=1` is the deliberate opt-out.
  const build = process.env.KORREKT_HA_NO_BUILD === "1" ? "--no-build" : "--build";
  await must([...COMPOSE, "up", "-d", build], 600_000);

  // The replicas wait for the store themselves, but waiting here keeps a cluster that
  // failed to form from being reported as "a replica is unhealthy".
  const base = await storeAddress();
  await waitFor(
    "the store cluster to elect a leader with all three voters",
    async () => {
      const status = await readStoreStatus(base);
      return (
        status?.store?.open === true &&
        Boolean(status.store.leader?.node_id) &&
        (status.store.nodes?.length ?? 0) === 3
      );
    },
    120_000,
    500,
  );

  for (const service of APP_SERVICES) {
    await waitFor(
      `${service} to become healthy`,
      async () => {
        try {
          const id = await containerId(service);
          const status = await must([
            "inspect",
            "-f",
            "{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}",
            id,
          ]);
          return status === "healthy";
        } catch {
          return false;
        }
      },
      120_000,
      1_000,
    );
    // A previous run may have disabled the restart policy on a victim.
    await must(["update", "--restart=on-failure:3", await containerId(service)]);
  }
  await waitFor(
    "the proxy to answer",
    async () => {
      try {
        const answer = await request(`${PROXY}/healthz`, {
          headers: { host: "github.localhost" },
          timeoutMs: 3_000,
        });
        return answer.status === 200;
      } catch {
        return false;
      }
    },
    60_000,
    500,
  );
  return "three replicas behind the proxy on 127.0.0.1:18080 and three store voters behind rqlite.cluster:4001";
}

export async function proxySpreads(): Promise<string> {
  const seen = new Set<string>();
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const answer = await request<{ instance?: string }>(`${PROXY}/healthz`, {
      headers: { host: "github.localhost" },
    });
    const instance = expectStatus(answer, 200, "GET /healthz through the proxy").instance;
    if (instance) seen.add(instance);
  }
  if (seen.size < 3) {
    throw new DrillFailure(
      current,
      `the proxy answered from ${seen.size} replica(s): ${[...seen].join(", ") || "none"}. ` +
        "Round-robin over three healthy upstreams should name all three.",
    );
  }
  return `12 requests through the proxy were answered by ${[...seen].sort().join(", ")}`;
}
