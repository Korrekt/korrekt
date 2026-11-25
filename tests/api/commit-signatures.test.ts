import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { fixture, installCleanup, json } from "./fixtures";

installCleanup();

describe("commit signatures (0086)", () => {
  const fixtures = join(import.meta.dir, "..", "fixtures", "signatures");
  const vector = (name: string) => readFileSync(join(fixtures, name), "utf8");
  const RSA_COMMIT = "1".repeat(40);
  const SSH_COMMIT = "2".repeat(40);

  function signedFixture(object?: string) {
    return fixture({
      commitObjects: {
        [RSA_COMMIT]: object ?? vector("rsa-gpg.commit"),
        [SSH_COMMIT]: vector("ed25519-ssh.commit"),
      },
    });
  }

  async function addKey(request: Awaited<ReturnType<typeof fixture>>["request"], kind: string) {
    if (kind === "gpg") {
      return await request("/api/v3/user/gpg_keys", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ armored_public_key: vector("rsa-gpg.pub.asc") }),
      });
    }
    return await request("/api/v3/user/ssh_signing_keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: vector("ed25519-ssh.pub"), title: "Laptop" }),
    });
  }

  test("a registered key turns a signed commit into a verified one", async () => {
    const { request } = await signedFixture();
    expect((await addKey(request, "gpg")).status).toBe(201);

    const commit = await json(await request(`/api/v3/repos/acme/widgets/commits/${RSA_COMMIT}`));
    expect(commit.commit.verification.verified).toBe(true);
    expect(commit.commit.verification.reason).toBe("valid");
    expect(commit.commit.verification.signature).toContain("BEGIN PGP SIGNATURE");
    expect(commit.commit.verification.payload).toContain("RSA signed commit");
  });

  test("removing the key makes the same commit unknown rather than verified", async () => {
    const { request } = await signedFixture();
    const added = await json(await addKey(request, "gpg"));
    await request(`/api/v3/user/gpg_keys/${added.id}`, { method: "DELETE" });

    const commit = await json(await request(`/api/v3/repos/acme/widgets/commits/${RSA_COMMIT}`));
    expect(commit.commit.verification.verified).toBe(false);
    expect(commit.commit.verification.reason).toBe("unknown_key");
  });

  test("a commit whose bytes changed after signing is invalid, not unverified", async () => {
    const tampered = vector("rsa-gpg.commit").replace("RSA signed commit", "RSA signed commit!");
    const { request } = await signedFixture(tampered);
    await addKey(request, "gpg");
    const commit = await json(await request(`/api/v3/repos/acme/widgets/commits/${RSA_COMMIT}`));
    expect(commit.commit.verification.verified).toBe(false);
    expect(commit.commit.verification.reason).toBe("invalid");
  });

  test("an SSH signature verifies against an SSH signing key", async () => {
    const { request } = await signedFixture();
    expect((await addKey(request, "ssh")).status).toBe(201);
    const commit = await json(await request(`/api/v3/repos/acme/widgets/commits/${SSH_COMMIT}`));
    expect(commit.commit.verification.verified).toBe(true);
    expect(commit.commit.verification.signature).toContain("BEGIN SSH SIGNATURE");
  });

  test("the key list is the account's, and a duplicate is refused", async () => {
    const { request } = await signedFixture();
    const added = await json(await addKey(request, "gpg"));
    expect(added.key_id).toBe("C73CF988C014AADE");
    expect(added.fingerprint).toBe("C6C4CC393B1AA790DF79DCEBC73CF988C014AADE");
    expect(added.emails.map((entry: { email: string }) => entry.email)).toEqual([
      "signer@example.com",
    ]);

    const again = await addKey(request, "gpg");
    expect(again.status).toBe(422);
    expect((await json(again)).message).toContain("already on this account");

    const listed = await json(await request("/api/v3/user/gpg_keys"));
    expect(listed).toHaveLength(1);
    const read = await json(await request(`/api/v3/repos/../user/gpg_keys/${added.id}`));
    expect(read.key_id).toBe("C73CF988C014AADE");
    const publicList = await json(await request("/api/v3/users/octocat/gpg_keys"));
    expect(publicList).toHaveLength(1);
  });

  test("a key that is not a key is refused by shape", async () => {
    const { request } = await signedFixture();
    const wrong = await request("/api/v3/user/gpg_keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ armored_public_key: "not a key" }),
    });
    expect(wrong.status).toBe(422);

    const brokenSsh = await request("/api/v3/user/ssh_signing_keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "ssh-ed25519 AAAA" }),
    });
    expect(brokenSsh.status).toBe(422);
  });

  test("adding and removing a key is audited in the same write", async () => {
    const { request, store } = await signedFixture();
    const added = await json(await addKey(request, "gpg"));
    await request(`/api/v3/user/gpg_keys/${added.id}`, { method: "DELETE" });
    // An account-level action has no group scope, and the group's log is the scope
    // prefix, so the rows are read from the store rather than the admin route the fixture
    // token is not entitled to.
    const rows = (await store.audit.list()).filter((row) => row.action === "signing_key.add");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ scope: "", detail: { kind: "gpg" } });
    const removed = (await store.audit.list()).filter((row) => row.action === "signing_key.remove");
    expect(removed).toHaveLength(1);
  });

  test("GraphQL answers the signature and its signer", async () => {
    const { request } = await signedFixture();
    await addKey(request, "gpg");
    const response = await request("/api/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: `query { repository(owner: "acme", name: "widgets") { object(expression: "${RSA_COMMIT}") { ... on Commit { oid signature { isValid state signer { login } } } } } }`,
      }),
    });
    const body = await json(response);
    expect(body.errors).toBeUndefined();
    expect(body.data.repository.object.signature).toMatchObject({
      isValid: true,
      state: "valid",
      signer: { login: "octocat" },
    });
  });
});
