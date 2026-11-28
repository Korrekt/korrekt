/**
 * Fill a development instance with a realistic repository, issues, pulls and history.
 * Run it inside the app container, where the store and the app's own port are reachable:
 *
 *   docker compose exec -T app bun scripts/seed-demo.ts
 *
 * It mints short-lived tokens for the demo people, so it needs no credential from the
 * caller. It deletes and recreates only `octocat/enroute-041`.
 */

import { ACCESS_TOKEN_SCOPES, mintAccessToken } from "../../src/auth/access-token";
import { config } from "../../src/config";
import { rqliteDriver, waitForStore } from "../../src/store/sql";
import { createSqlStore } from "../../src/store/sql-store";
import { createApi, type Api } from "./api";
import { backdate, clearScope } from "./backdate";
import { ISSUES, SELECTED_TITLE } from "./issues";
import {
  createLabels,
  createMilestones,
  createPulls,
  createRepository,
  resetRepository,
  seedBranches,
  seedTree,
} from "./tree";

const OWNER = "octocat";
const NAME = "enroute-041";
const KEY = `${OWNER}/${NAME}`;
const PEOPLE: Array<{ login: string; sub: string; groups: string[] }> = [
  { login: "octocat", sub: "user-octocat", groups: ["korrekt:admin", "korrekt:acme:write"] },
  { login: "anner", sub: "user-anner", groups: ["korrekt:admin"] },
  { login: "bjorn", sub: "user-bjorn", groups: ["korrekt:admin"] },
  { login: "dana", sub: "user-dana", groups: ["korrekt:admin"] },
];

interface Person {
  login: string;
  api: Api;
}

async function mintTokens(
  store: Awaited<ReturnType<typeof createSqlStore>>,
): Promise<Array<{ login: string; token: string }>> {
  const now = Math.floor(Date.now() / 1000);
  const minted: Array<{ login: string; token: string }> = [];
  for (const person of PEOPLE) {
    const token = mintAccessToken({
      name: `screenshot-seed-${person.login}`,
      sub: person.sub,
      login: person.login,
      groups: person.groups,
      scopes: ACCESS_TOKEN_SCOPES,
      now,
      expiresAt: now + 86_400,
    });
    await store.tokens.create(token.record, token.hash);
    minted.push({ login: person.login, token: token.token });
  }
  return minted;
}

export async function main(): Promise<void> {
  const base = process.env.KORREKT_URL ?? "http://localhost:3000";
  const driver = rqliteDriver({ url: config.storeUrl });
  await waitForStore(driver);
  const store = await createSqlStore({
    driver,
    dataDir: config.dataDir,
    now: () => Math.floor(Date.now() / 1000),
  });

  try {
    const people = new Map<string, Person>();
    for (const { login, token } of await mintTokens(store)) {
      const api = createApi(base, token);
      await api.request("/user");
      people.set(login, { login, api });
    }
    const octocat = people.get("octocat");
    if (!octocat) throw new Error("the octocat token was not minted");

    await resetRepository(octocat.api, KEY);
    // The delete route removes the repository record and Enroute's repository; this is
    // the demo script's own cleanup of the scoped rows the API leaves behind.
    await clearScope(driver, KEY);
    await createRepository(
      octocat.api,
      NAME,
      "A reference deployment of Enroute 0.4.1 with Korrekt answering its hooks.",
    );
    const seedPull = await seedTree(octocat.api, KEY);

    // The seed pull consumed #1. The console screenshot wants a history, so start the
    // issue sequence at #20 rather than at #2.
    await driver.execute(
      `INSERT INTO counters (kind, scope, name, value) VALUES (?, ?, ?, ?)
       ON CONFLICT(kind, scope, name) DO UPDATE SET value = excluded.value`,
      ["counters", KEY, "issue", 19],
    );

    await createLabels(octocat.api, KEY);
    const milestones = await createMilestones(octocat.api, KEY);

    const numbers = new Map<string, number>();
    // The screenshot selects the health-check issue. Creation order is the issue number,
    // so it needs to be among the newest rows to appear in the console's first page.
    const ordered = [
      ...ISSUES.filter((issue) => issue.title !== SELECTED_TITLE),
      ...ISSUES.filter((issue) => issue.title === SELECTED_TITLE),
    ];
    for (const issue of ordered) {
      const created = await octocat.api.request<{ number: number }>(`/repos/${KEY}/issues`, {
        method: "POST",
        body: JSON.stringify({
          title: issue.title,
          body: issue.body,
          labels: issue.labels,
          assignees: issue.assignees ?? [],
          priority: issue.priority,
          status: issue.status,
          ...(issue.milestone ? { milestone: milestones[issue.milestone - 1] } : {}),
        }),
      });
      numbers.set(issue.title, created.number);
      if (issue.closed) {
        await octocat.api.request(`/repos/${KEY}/issues/${created.number}`, {
          method: "PATCH",
          body: JSON.stringify({ state: "closed" }),
        });
      }
      for (const comment of issue.comments ?? []) {
        const author = people.get(comment.author) ?? octocat;
        await author.api.request(`/repos/${KEY}/issues/${created.number}/comments`, {
          method: "POST",
          body: JSON.stringify({ body: comment.body }),
        });
      }
      for (const reaction of issue.reactions ?? []) {
        const author = people.get(reaction.author) ?? octocat;
        await author.api.request(`/repos/${KEY}/issues/${created.number}/reactions`, {
          method: "POST",
          body: JSON.stringify({ content: reaction.content }),
        });
      }
    }

    await seedBranches(octocat.api, KEY);
    const pulls = await createPulls(octocat.api, KEY);
    const selected = numbers.get(SELECTED_TITLE);
    if (selected === undefined) throw new Error(`missing fixture: ${SELECTED_TITLE}`);
    await backdate(driver, KEY, selected);

    console.log(
      `Seeded ${KEY}: ${ISSUES.length} issues, ${pulls.length} pulls, seed pull #${seedPull}.`,
    );
    console.log(`${config.publicUrl}/${KEY}/issues?selected=${selected}`);
    console.log(`${config.publicUrl}/${KEY}/blob/main/compose.yaml`);
  } finally {
    await store.close();
    driver.close();
  }
}
