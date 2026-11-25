import { DrillFailure, PROXY, REPO, current } from "./config";
import { waitFor } from "./docker";
import { expectStatus, request, type Answer, waitForProxyHealthz } from "./http";
import { type Seed } from "./steps-credentials";
import {
  killStoreNode,
  restartStoreNode,
  storeAddress,
  storeLeader,
  storeService,
  waitForNewLeader,
} from "./store";

// ── store failover ───────────────────────────────────────────────────────────

/**
 * The statuses that tell a client "the write did not happen, ask again". The app answers
 * 500 for an unhandled store error (`api.onError`), and the proxy can answer 502/504 when
 * a dead upstream never produced a response; all of them are failures the client sees.
 * The promise being checked is not "this is always 503" but "this is never a 2xx for a
 * row that does not exist".
 */
const RETRYABLE_STORE_STATUSES: ReadonlyArray<number> = [500, 502, 503, 504];

async function createIssue(
  token: string,
  title: string,
): Promise<Answer<{ number?: number; title?: string }>> {
  return request(`${PROXY}/api/v3/repos/${REPO}/issues`, {
    method: "POST",
    token,
    headers: { "content-type": "application/json", host: "github.localhost" },
    body: JSON.stringify({ title, body: "Written by the store failover drill." }),
  });
}

async function issuesThroughProxy(
  token: string,
): Promise<Array<{ number: number; title: string }>> {
  return expectStatus(
    await request(`${PROXY}/api/v3/repos/${REPO}/issues?state=all&per_page=100`, {
      token,
      headers: { host: "github.localhost" },
    }),
    200,
    "reading issues through the proxy",
  );
}

/**
 * Issue lists are a weak read: any voter may answer, and a follower can lag the write by
 * an election or a few milliseconds. The drill's assertion is "the row is there", not
 * "this one node had it already", so the read is bounded and repeated rather than a
 * single sample that would make a working cluster look broken.
 */
async function waitForIssues(
  token: string,
  predicate: (rows: Array<{ number: number; title: string }>) => boolean,
  what: string,
): Promise<Array<{ number: number; title: string }>> {
  let latest: Array<{ number: number; title: string }> = [];
  await waitFor(
    what,
    async () => {
      latest = await issuesThroughProxy(token).catch(() => []);
      return predicate(latest);
    },
    30_000,
    250,
  );
  return latest;
}

export async function storeLeaderFailover(seed: Seed): Promise<string> {
  const base = await storeAddress();
  const previous = await storeLeader(base);
  const service = storeService(previous);
  const id = await killStoreNode(service);

  // Both promises start at the kill: the election and the app's liveness are the two
  // things a lost leader is allowed to interrupt, and both must recover without a restart.
  const election = waitForNewLeader(base, previous, 30_000);
  const health = waitForProxyHealthz();
  const [{ nodeId: elected, elapsedMs: electionMs }, healthMs] = await Promise.all([
    election,
    health,
  ]);

  const title = `HA drill failover probe ${Date.now()}`;
  const created = await createIssue(seed.token, title);
  const issue = expectStatus(created, 201, "creating an issue after the failover");
  if (typeof issue.number !== "number") {
    throw new DrillFailure(
      current,
      `the created issue carried no number: ${created.text.slice(0, 200)}`,
    );
  }
  await waitForIssues(
    seed.token,
    (rows) => rows.some((row) => row.number === issue.number && row.title === title),
    `issue #${issue.number} to be readable through the proxy`,
  );

  await restartStoreNode(id, service);

  return (
    `node ${previous} was killed; node ${elected} was leader ${Math.round(electionMs)}ms later; ` +
    `the proxy answered /healthz within ${Math.round(healthMs)}ms; issue #${issue.number} was ` +
    `written through the new leader and read back; ${service} rejoined as a follower`
  );
}

export async function writeDuringElection(seed: Seed): Promise<string> {
  const base = await storeAddress();
  const previous = await storeLeader(base);
  const service = storeService(previous);
  const id = await killStoreNode(service);

  // The attempt is issued in the window between the kill and the new leader, so it cannot
  // be a write that merely happened to arrive after the cluster healed.
  const title = `HA drill election-window probe ${Date.now()}`;
  const attemptBegan = performance.now();
  const attempt = createIssue(seed.token, title);
  attempt.catch(() => undefined);
  const { nodeId: elected, elapsedMs: electionMs } = await waitForNewLeader(base, previous, 30_000);
  const answered = await attempt;
  const attemptMs = Math.round(performance.now() - attemptBegan);

  const succeeded = answered.status === 201;
  if (!succeeded && !RETRYABLE_STORE_STATUSES.includes(answered.status)) {
    throw new DrillFailure(
      current,
      `a write during the election answered ${answered.status}, which a client cannot tell is ` +
        `retryable: ${answered.text.slice(0, 200)}`,
    );
  }

  const present = (
    succeeded
      ? await waitForIssues(
          seed.token,
          (rows) => rows.some((row) => row.title === title),
          "the write that answered 201 to become readable",
        )
      : await issuesThroughProxy(seed.token)
  ).filter((row) => row.title === title);

  const retried = await createIssue(seed.token, title);
  const retryIssue = expectStatus(retried, 201, "retrying the issue through the new leader");
  const after = await waitForIssues(
    seed.token,
    (rows) => rows.some((row) => row.number === retryIssue.number),
    `the retried issue #${retryIssue.number} to be readable`,
  );
  if (!after.some((row) => row.number === retryIssue.number)) {
    throw new DrillFailure(current, `the retried issue #${retryIssue.number} is not readable`);
  }
  const carrying = after.filter((row) => row.title === title).length;

  await restartStoreNode(id, service);

  const outcome = succeeded
    ? "answered 201 and the row was readable"
    : `answered ${answered.status} after ${attemptMs}ms, so the failure was visible` +
      (present.length > 0 ? " (and the row landed anyway, which is at-least-once)" : "");

  return (
    `node ${previous} was killed; the attempt issued immediately after ${outcome}; node ` +
    `${elected} was leader ${Math.round(electionMs)}ms later; the retry answered 201 and ` +
    `${carrying} row(s) carry the title`
  );
}
