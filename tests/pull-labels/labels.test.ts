import { afterEach, describe, expect, test } from "bun:test";
import { PULL_NUMBER, cleanup, json, fixture } from "./fixtures";

afterEach(cleanup);

describe("labels and assignees on a pull request", () => {
  test("adds, replaces and removes labels through the issue routes", async () => {
    const { request, store, base } = await fixture();

    const added = await request(`${base}/issues/${PULL_NUMBER}/labels`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ labels: ["bug", "triage"] }),
    });
    expect(added.status).toBe(200);
    const addedLabels = await json(added);
    expect(addedLabels.map((label: { name: string }) => label.name)).toEqual(["bug", "triage"]);

    const pull = await request(`${base}/pulls/${PULL_NUMBER}`);
    expect(pull.status).toBe(200);
    const pullBody = await json(pull);
    expect(pullBody.labels.map((label: { name: string }) => label.name)).toEqual(["bug", "triage"]);
    // Shaped like the issue endpoints' labels, so both halves of the API agree.
    expect(pullBody.labels[0]).toMatchObject({
      name: "bug",
      color: "ededed",
      default: false,
      description: null,
    });
    expect(typeof pullBody.labels[0].id).toBe("number");
    expect(pullBody.labels[0].url).toBe(
      "http://api.github.localhost/repos/acme/widgets/labels/bug",
    );

    // The same pull read back as an issue, which is how `gh issue view` reaches it.
    const issueView = await request(`${base}/issues/${PULL_NUMBER}`);
    expect(issueView.status).toBe(200);
    const issueBody = await json(issueView);
    expect(issueBody.labels.map((label: { name: string }) => label.name)).toEqual([
      "bug",
      "triage",
    ]);
    expect(issueBody.pull_request).toBeTruthy();
    expect(issueBody.state).toBe("open");

    const replaced = await request(`${base}/issues/${PULL_NUMBER}/labels`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ labels: ["enhancement", "bug"] }),
    });
    expect(replaced.status).toBe(200);
    expect((await json(replaced)).map((label: { name: string }) => label.name)).toEqual([
      "enhancement",
      "bug",
    ]);

    const removed = await request(`${base}/issues/${PULL_NUMBER}/labels/bug`, {
      method: "DELETE",
    });
    expect(removed.status).toBe(204);

    const after = await json(await request(`${base}/pulls/${PULL_NUMBER}`));
    expect(after.labels.map((label: { name: string }) => label.name)).toEqual(["enhancement"]);

    // Every write went through the store's compare-and-set (D7).
    const stored = await store.repo("acme/widgets").pulls.get(String(PULL_NUMBER));
    expect(stored?.labels).toEqual(["enhancement"]);
    expect(stored?.version).toBeGreaterThan(1);
  });

  test("assigns and unassigns through the issue routes", async () => {
    const { request, store, base } = await fixture();

    const assigned = await request(`${base}/issues/${PULL_NUMBER}/assignees`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ assignees: ["octocat", "hubot"] }),
    });
    expect(assigned.status).toBe(200);
    const assignedBody = await json(assigned);
    expect(assignedBody.assignees.map((user: { login: string }) => user.login)).toEqual([
      "octocat",
      "hubot",
    ]);
    expect(assignedBody.pull_request).toBeTruthy();

    const pull = await json(await request(`${base}/pulls/${PULL_NUMBER}`));
    expect(pull.assignees.map((user: { login: string }) => user.login)).toEqual([
      "octocat",
      "hubot",
    ]);
    expect(pull.assignee.login).toBe("octocat");

    const unassigned = await request(`${base}/issues/${PULL_NUMBER}/assignees`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ assignees: ["octocat"] }),
    });
    expect(unassigned.status).toBe(200);
    expect((await json(unassigned)).assignees.map((user: { login: string }) => user.login)).toEqual(
      ["hubot"],
    );

    const stored = await store.repo("acme/widgets").pulls.get(String(PULL_NUMBER));
    expect(stored?.assignees).toEqual(["hubot"]);
  });

  test("accepts labels and assignees on the pull edit route", async () => {
    const { request, base } = await fixture();

    const edited = await request(`${base}/pulls/${PULL_NUMBER}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "Add a widget, revised",
        labels: ["bug"],
        assignees: ["hubot"],
      }),
    });
    expect(edited.status).toBe(200);
    const body = await json(edited);
    expect(body.title).toBe("Add a widget, revised");
    expect(body.labels.map((label: { name: string }) => label.name)).toEqual(["bug"]);
    expect(body.assignees.map((user: { login: string }) => user.login)).toEqual(["hubot"]);
  });

  test("answers 404 for a number that is neither an issue nor a pull", async () => {
    const { request, base } = await fixture();

    const labels = await request(`${base}/issues/999/labels`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ labels: ["bug"] }),
    });
    expect(labels.status).toBe(404);

    const assignees = await request(`${base}/issues/999/assignees`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ assignees: ["octocat"] }),
    });
    expect(assignees.status).toBe(404);

    const view = await request(`${base}/issues/999`);
    expect(view.status).toBe(404);
  });
});
