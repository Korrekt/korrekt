import { afterEach, describe, expect, test } from "bun:test";
import { EnrouteError } from "../../src/enroute/grpc/status";
import { NOW, cleanup, REPOSITORY, offline, lookup, fixture, html } from "./fixtures";

afterEach(cleanup);

describe("the web tier keeps the status the API gave it", () => {
  test("an unreachable forge is 502, never 404", async () => {
    const { app, signedIn } = fixture(offline());
    const cookie = await signedIn(["korrekt:acme:write"]);

    const response = await app.request("/acme/widgets", { headers: { cookie } });
    expect(response.status).toBe(502);

    const page = await html(response);
    // The status is the page title; the framework's PageHeader owns the markup around it.
    expect(page).toMatch(/<h1[^>]*>\s*(?:<span>)?502(?:<\/span>)?\s*<\/h1>/);
    expect(page).toContain("could not be reached");
    expect(page).toContain("temporary");
    // The old copy: a reader was told the repository does not exist during an outage.
    expect(page).not.toContain("Repository not found");
    // A repository that may exist must not be offered a "create it" link.
    expect(page).not.toContain('class="btn btn--primary" href="/new"');
  });

  test("a refusal from the API is a 403 that names the permission", async () => {
    const { app, signedIn } = fixture(lookup(async () => REPOSITORY));
    // Signed in, but with no `korrekt:acme:write` claim: the API refuses the write.
    const cookie = await signedIn([]);

    const response = await app.request("/acme/widgets/pulls", {
      method: "POST",
      headers: {
        cookie,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "title=A+pull&head=feature&base=main",
    });
    expect(response.status).toBe(403);

    const page = await html(response);
    expect(page).toMatch(/<h1[^>]*>\s*(?:<span>)?403(?:<\/span>)?\s*<\/h1>/);
    expect(page).toContain("does not have permission");
    // The API said which permission, and the page repeats it.
    expect(page).toContain("push");
    expect(page).not.toContain("Repository not found");
    expect(page).not.toContain("could not be reached");
    expect(page).not.toContain('class="btn btn--primary" href="/new"');
  });

  test("an unmatched address and a route's c.notFound() both render the shell", async () => {
    const { app, signedIn } = fixture(lookup(async () => REPOSITORY));
    const cookie = await signedIn(["korrekt:acme:admin"]);

    for (const path of [
      // No route matches at all.
      "/zzz/yyy/xxx/qqq",
      // The route matches and refuses the section with c.notFound().
      "/acme/widgets/settings/protection",
    ]) {
      const response = await app.request(path, { headers: { cookie } });
      expect(response.status).toBe(404);
      const page = await response.text();
      expect(page).toContain("<!DOCTYPE html>");
      expect(page).toContain('href="/"');
      // The shell still knows the viewer it was signed in as.
      expect(page).toContain('aria-label="Create new"');
      expect(page).not.toBe("404 Not Found\n");
    }

    // An API caller is not a reader: it keeps the API's plain answer, not the shell.
    for (const request of [
      { path: "/api/v3/nope", host: "github.localhost" },
      { path: "/nope", host: "api.github.localhost" },
    ]) {
      const response = await app.request(request.path, {
        headers: { host: request.host, cookie },
      });
      expect(response.status).toBe(404);
      // Whatever the API's shape is, it is not a page.
      expect(response.headers.get("content-type")).not.toContain("text/html");
    }
  });

  test("a repository that genuinely does not exist is still 404", async () => {
    const { app, signedIn } = fixture(
      lookup(async (key) => {
        throw new EnrouteError(5, `no such repository: ${key}`);
      }),
    );
    const cookie = await signedIn(["korrekt:acme:write"]);

    const response = await app.request("/acme/missing", { headers: { cookie } });
    expect(response.status).toBe(404);

    const page = await html(response);
    expect(page).toContain("Repository not found.");
    expect(page).not.toContain("could not be reached");
  });

  test("a refused session is 401, while an anonymous visit keeps 404", async () => {
    const { app } = fixture(lookup(async () => REPOSITORY));

    // A stale or forged cookie is an identity the API refused. That is "you are not who
    // you say", and the page says so instead of claiming the repository is missing.
    const stale = await app.request("/acme/hidden", {
      headers: { cookie: "korrekt_session=not-a-session" },
    });
    expect(stale.status).toBe(401);

    const page = await html(stale);
    expect(page).toContain("session is no longer accepted");
    expect(page).not.toContain("Repository not found");

    // Nobody presented an identity here, and public browsing is the point of the forge
    // (D31): the API challenges a credential-less request, and GitHub's 404 is the more
    // useful answer for a visitor who is not claiming to be anyone.
    const anonymous = await app.request("/acme/hidden");
    expect(anonymous.status).toBe(404);
  });

  test("a page's calls are charged to the visitor, not to one shared bucket", async () => {
    const { app, deps } = fixture(lookup(async () => REPOSITORY));
    const ip = "203.0.113.7";

    await app.request("/acme/widgets", { headers: { "x-forwarded-for": ip } });

    const usage = deps.usage;
    if (!usage) throw new Error("the fixture has no usage store");
    const spent = async (principal: string) =>
      (
        await usage.peek({
          principal,
          resource: "core",
          limit: 60,
          windowSeconds: 3600,
          now: NOW,
        })
      ).used;

    // The page's calls cost the visitor their own budget; a caller with no address —
    // what every page render used to be — spends nothing on their behalf.
    expect(await spent(`ip:${ip}`)).toBeGreaterThan(0);
    expect(await spent("ip:unknown")).toBe(0);
  });

  test("a spent budget is 429, never 'repository not found'", async () => {
    const { app } = fixture(lookup(async () => REPOSITORY));
    const ip = "203.0.113.9";

    for (let index = 0; index < 60; index += 1) {
      const charged = await app.request("/api/v3/repos/acme/widgets", {
        headers: { "x-forwarded-for": ip },
      });
      expect(charged.status).toBe(200);
    }

    const response = await app.request("/acme/widgets", { headers: { "x-forwarded-for": ip } });
    expect(response.status).toBe(429);

    const page = await html(response);
    expect(page).toMatch(/<h1[^>]*>\s*(?:<span>)?429(?:<\/span>)?\s*<\/h1>/);
    expect(page).toContain("request budget");
    expect(page).not.toContain("Repository not found");
    // The route answers 404 with the repository's name in the title; the reader is
    // looking at the refusal, so the tab must not still say the repository is missing.
    expect(page).toMatch(/<title>429 · Korrekt<\/title>/);
    expect(page).not.toContain("Not found · Korrekt");
  });
});
