import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { visibilityOf } from "../../store/types";
import { DeleteAccountPage } from "../pages";
import { auditWeb } from "../runtime/audit-web";

export function registerSettingsAccount(web: Hono, rt: WebRuntime): void {
  const { deps, viewer, fail, sessionClaims } = rt;
  /**
   * Consumes a verification token. The link arrives by mail, so the person clicking it is
   * whoever can read that address — which is the proof.
   */
  web.get("/settings/emails/verify", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const token = c.req.query("token") ?? "";

    const record = await deps.deps.store.users.get(login);
    const emails = (record?.emails ?? []).map((entry) => ({ ...entry }));
    const target = emails.find((entry) => entry.token && entry.token === token);
    if (!record || !target) {
      return fail(c, 400, "That verification link is not valid any more.", {
        title: "Verify email",
        viewer: { login },
      });
    }

    target.verified = true;
    delete target.token;
    if (!emails.some((entry) => entry.primary)) target.primary = true;

    await deps.deps.store.users.put(
      { ...record, emails, version: record.version + 1, updatedAt: deps.now() },
      record.version,
    );
    await auditWeb(c, deps, {
      action: "email.verify",
      claims: { sub: login, login },
      target: target.address,
    });
    return c.redirect("/settings/emails?status=verified", 303);
  });

  /**
   * Everything this person authored, as one JSON file. It is assembled from the store
   * rather than the API so it cannot be truncated by pagination.
   */
  web.get("/settings/export", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);

    const mine = (login: string) => login === claims.login;
    const profile = await deps.deps.store.users.get(claims.login);
    const repositories: Array<Record<string, unknown>> = [];
    const issues: Array<Record<string, unknown>> = [];
    const pulls: Array<Record<string, unknown>> = [];

    for (const meta of await deps.deps.store.repositories.list()) {
      if (meta.createdBy.login === claims.login) {
        repositories.push({
          key: meta.key,
          description: meta.description,
          visibility: visibilityOf(meta),
          private: visibilityOf(meta) !== "public",
        });
      }
      const repo = deps.deps.store.repo(meta.key);
      for (const issue of await repo.issues.list()) {
        if (!mine(issue.author.login)) continue;
        issues.push({
          repo: meta.key,
          number: issue.number,
          title: issue.title,
          body: issue.body,
          state: issue.state,
          createdAt: issue.createdAt,
        });
      }
      for (const pull of await repo.pulls.list()) {
        if (!mine(pull.author.login)) continue;
        pulls.push({
          repo: meta.key,
          number: pull.number,
          title: pull.title,
          body: pull.body,
          state: pull.state,
          createdAt: pull.createdAt,
        });
      }
    }

    const body = JSON.stringify(
      {
        exportedAt: new Date(deps.now() * 1000).toISOString(),
        login: claims.login,
        profile: profile ?? null,
        repositories,
        issues,
        pulls,
      },
      null,
      2,
    );

    return c.body(body, 200, {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="${claims.login}-korrekt-export.json"`,
    });
  });

  /**
   * Deletes the account, not the work. A last admin of a Korrekt-managed group is refused:
   * that group would have nobody who can administer it, which is a trap rather than a
   * control.
   */
  /** The confirmation the Danger rail item lands on; the POST below is the act itself. */
  web.get("/settings/delete", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);
    return c.render(<DeleteAccountPage login={claims.login} />, {
      title: "Delete account",
      viewer: { login: claims.login },
    });
  });

  web.post("/settings/delete", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== claims.login) {
      return c.text(`Type ${claims.login} to confirm.\n`, 422);
    }

    const blocking = (await deps.deps.store.groups.list()).filter((group) => {
      const source = group.membershipSource === "korrekt";
      return (
        source && (group.admins ?? []).includes(claims.login) && (group.admins ?? []).length === 1
      );
    });
    if (blocking.length > 0) {
      return c.text(
        `Add another admin to ${blocking.map((group) => group.key).join(", ")} first.\n`,
        409,
      );
    }

    const record = await deps.deps.store.users.get(claims.login);
    if (record) await deps.deps.store.users.delete(record.id, record.version);
    for (const edge of await deps.deps.store.follows.list()) {
      if (edge.follower === claims.login || edge.followee === claims.login) {
        await deps.deps.store.follows.delete(edge.id, edge.version);
      }
    }
    const avatar = await deps.deps.store.avatars.get(claims.login);
    if (avatar) await deps.deps.store.avatars.delete(avatar.id, avatar.version);

    for (const session of await deps.deps.store.sessions.list()) {
      if (session.login !== claims.login || session.endedAt !== undefined) continue;
      await deps.deps.store.sessions.put(
        { ...session, endedAt: deps.now(), version: session.version + 1 },
        session.version,
      );
      if (!(await deps.deps.store.revocations.has(session.id))) {
        await deps.deps.store.revocations.put(
          {
            id: session.id,
            sub: claims.sub,
            exp: deps.now() + 60 * 60 * 24 * 30,
            revokedAt: deps.now(),
            reason: "account deleted",
            version: 1,
          },
          0,
        );
      }
    }

    await auditWeb(c, deps, { action: "profile.delete", claims, target: claims.login });
    c.header("Set-Cookie", deps.session.clearCookie());
    return c.redirect("/", 303);
  });
}
