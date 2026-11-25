import {
  APP_SERVICES,
  DrillFailure,
  MERGE_TTL_SECONDS,
  RECEIVER_PORT,
  RECEIVER_URL,
  REPO,
  current,
} from "./config";
import { killReplica, replicaUrl, waitFor } from "./docker";
import { expectStatus, firstHealthy, ipOwners, request } from "./http";
import { type Seed } from "./steps-credentials";

interface Hop {
  guid: string;
  ip: string;
  outcome: "holding" | "aborted" | "answered";
}

export async function webhookSettledOnce(seed: Seed): Promise<string> {
  const hops: Hop[] = [];
  const receiver = Bun.serve({
    port: RECEIVER_PORT,
    hostname: "0.0.0.0",
    idleTimeout: 0,
    async fetch(incoming) {
      const guid = incoming.headers.get("x-github-delivery") ?? "unknown";
      const ip = receiver.requestIP(incoming)?.address ?? "";
      await incoming.arrayBuffer().catch(() => undefined);

      // The first attempt is held open so the replica that owns it can be killed
      // mid-flight. A later attempt for the same GUID is the retry, and it is answered.
      if (hops.some((hop) => hop.guid === guid)) {
        hops.push({ guid, ip, outcome: "answered" });
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      const hop: Hop = { guid, ip, outcome: "holding" };
      hops.push(hop);
      await new Promise<void>((resolve) => {
        incoming.signal.addEventListener("abort", () => {
          hop.outcome = "aborted";
          resolve();
        });
        // A holder is never answered; if nothing ever aborts this, the step's timeout
        // reports it rather than hanging the drill.
        setTimeout(resolve, 120_000);
      });
      return new Response("held", { status: 200 });
    },
  });

  try {
    const base = await replicaUrl(await firstHealthy());
    const token = seed.token;

    const hooks = await request<Array<{ id: number; config?: { url?: string } }>>(
      `${base}/api/v3/repos/${REPO}/hooks`,
      { token },
    );
    const existing = expectStatus(hooks, 200, "listing webhooks").find(
      (hook) => hook.config?.url === RECEIVER_URL,
    );
    const hookId =
      existing?.id ??
      expectStatus(
        await request<{ id: number }>(`${base}/api/v3/repos/${REPO}/hooks`, {
          method: "POST",
          token,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            config: { url: RECEIVER_URL, content_type: "json" },
            events: ["issues"],
            active: true,
          }),
        }),
        201,
        "creating the webhook",
      ).id;

    // Creating an issue emits an `issues` event, which is queued and drained by a replica.
    const marker = `HA drill webhook ${Date.now()}`;
    expectStatus(
      await request(`${base}/api/v3/repos/${REPO}/issues`, {
        method: "POST",
        token,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: marker, body: "Its delivery is the experiment." }),
      }),
      201,
      "creating the webhook trigger issue",
    );

    await waitFor("the webhook receiver to be contacted", async () => hops.length > 0, 90_000, 250);

    const holderIp = hops[0]?.ip ?? "";
    const owners = await ipOwners();
    const holder = owners.get(holderIp);
    if (!holder) {
      throw new DrillFailure(
        current,
        `the delivery came from ${holderIp}, which is not one of ${APP_SERVICES.join(", ")}`,
      );
    }

    await killReplica(holder);

    await waitFor(
      "the delivery to be retried and answered",
      async () => hops.some((hop) => hop.outcome === "answered"),
      (MERGE_TTL_SECONDS + 120) * 1_000,
      1_000,
    );
    const guid = hops[0]?.guid ?? "unknown";

    // A second successful settlement would be a duplicate delivery.
    await Bun.sleep(20_000);
    if (hops.filter((hop) => hop.outcome === "answered").length !== 1) {
      throw new DrillFailure(current, `the receiver answered ${hops.length} attempts for ${guid}`);
    }

    const alive = await firstHealthy();
    const log = await request<Array<{ guid: string; attempt?: number; status_code: number }>>(
      `${await replicaUrl(alive)}/api/v3/repos/${REPO}/hooks/${hookId}/deliveries?per_page=100`,
      { token },
    );
    const records = expectStatus(log, 200, "reading the delivery log").filter(
      (record) => record.guid === guid,
    );
    const settled = records.filter((record) => record.status_code === 200);
    if (settled.length !== 1) {
      throw new DrillFailure(
        current,
        `delivery ${guid} has ${settled.length} successful records (${records.length} total); ` +
          "exactly one settlement is the promise",
      );
    }

    return (
      `${holder} was killed holding ${guid}; one retry was answered by another replica ` +
      `(attempt ${String(settled[0]?.attempt)}), and the log holds one success`
    );
  } finally {
    receiver.stop(true);
  }
}
