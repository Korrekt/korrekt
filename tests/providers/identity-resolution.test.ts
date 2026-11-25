import { describe, expect, test } from "bun:test";

import { identity, person, provider, refusal, setup } from "./fixtures";

describe("providers: identity resolution", () => {
  test("a verified email auto-links to the existing account", async () => {
    const { service, store, clock } = setup();
    await person(store, "alice", "alice@example.com");
    await service.saveProvider(provider());

    const resolved = await service.resolveOidcLogin("okta", identity());
    expect(resolved).toMatchObject({ login: "alice", linked: true, created: false });
    expect(await store.users.list()).toHaveLength(1);

    clock.now += 60;
    const again = await service.resolveOidcLogin(
      "okta",
      identity({ email: undefined, emailVerified: undefined, groups: ["eng"] }),
    );
    expect(again.login).toBe("alice");
    expect(again.linked).toBe(false);
  });

  test("matching ignores the case of the address", async () => {
    const { service, store } = setup();
    await person(store, "alice", "Alice@Example.com");
    await service.saveProvider(provider());
    const resolved = await service.resolveOidcLogin(
      "okta",
      identity({ email: "ALICE@example.COM" }),
    );
    expect(resolved.login).toBe("alice");
  });

  test("auto-link happens only on a verified email", async () => {
    const { service, store } = setup();
    await person(store, "alice", "alice@example.com");
    await service.saveProvider(provider());

    const unverified = await refusal(
      service.resolveOidcLogin("okta", identity({ emailVerified: false })),
    );
    expect(unverified.code).toBe("email_unverified");
    expect(unverified.status).toBe(403);

    const silent = await refusal(
      service.resolveOidcLogin("okta", identity({ emailVerified: undefined })),
    );
    expect(silent.code).toBe("email_unverified");

    // No link was written, so the next verified attempt is still the first link.
    const resolved = await service.resolveOidcLogin("okta", identity());
    expect(resolved.linked).toBe(true);
  });

  test("a provider that asserts no email cannot auto-link", async () => {
    const { service, store } = setup();
    await person(store, "alice", "alice@example.com");
    await service.saveProvider(provider());
    const error = await refusal(service.resolveOidcLogin("okta", identity({ email: undefined })));
    expect(error.code).toBe("email_required");
  });

  test("auto-link can be switched off while a provider is still trusted", async () => {
    const { service, store } = setup();
    await person(store, "alice", "alice@example.com");
    await service.saveProvider(provider({ autoLink: false }));
    const error = await refusal(service.resolveOidcLogin("okta", identity()));
    expect(error.code).toBe("link_disabled");
  });

  test("auto-provision creates an account with the verified address", async () => {
    const { service, store } = setup();
    await service.saveProvider(provider({ autoProvision: true }));

    const resolved = await service.resolveOidcLogin(
      "okta",
      identity({ sub: "bob-1", email: "bob@example.com" }),
    );
    expect(resolved).toMatchObject({ login: "bob", created: true, linked: true });

    const created = await store.users.get("bob");
    expect(created?.email).toBe("bob@example.com");
    expect(created?.emails?.[0]).toMatchObject({ verified: true, primary: true });

    const second = await service.resolveOidcLogin(
      "okta",
      identity({ sub: "bob-2", email: "bob@example.com" }),
    );
    expect(second).toMatchObject({ login: "bob", created: false, linked: true });
    expect(await store.users.list()).toHaveLength(1);
  });

  test("a derived login that is taken gets a suffix", async () => {
    const { service, store } = setup();
    await person(store, "bob", "bob@example.org");
    await service.saveProvider(provider({ autoProvision: true }));
    const resolved = await service.resolveOidcLogin(
      "okta",
      identity({ sub: "bob-1", email: "bob@example.com" }),
    );
    expect(resolved.login).toBe("bob-2");
  });

  test("no account and no auto-provision is a refusal, not an empty session", async () => {
    const { service, store } = setup();
    await service.saveProvider(provider());
    const error = await refusal(
      service.resolveOidcLogin("okta", identity({ email: "stranger@example.com" })),
    );
    expect(error.code).toBe("provision_disabled");
    expect(await store.users.list()).toHaveLength(0);
  });

  test("group mapping translates and can drop what it does not name", async () => {
    const { service, store } = setup();
    await person(store, "alice", "alice@example.com");
    await service.saveProvider(
      provider({
        groupMapping: { eng: "widgets" },
        unmappedGroups: "drop",
      }),
    );
    const mapped = await service.resolveOidcLogin("okta", identity({ groups: ["eng", "sales"] }));
    expect(mapped.groups).toEqual(["widgets"]);

    await service.saveProvider(
      provider({ groupMapping: {}, unmappedGroups: "keep", clientSecret: undefined }),
    );
    const kept = await service.resolveOidcLogin("okta", identity({ groups: ["eng", "sales"] }));
    expect(kept.groups.sort()).toEqual(["eng", "sales"]);
  });

  test("a disabled provider and an unknown provider both refuse", async () => {
    const { service } = setup();
    await service.saveProvider(provider({ enabled: false }));
    const disabled = await refusal(service.resolveOidcLogin("okta", identity()));
    expect(disabled.code).toBe("provider_disabled");
    const missing = await refusal(service.resolveOidcLogin("nope", identity()));
    expect(missing.code).toBe("unknown_provider");
  });

  test("provider deletion removes its links", async () => {
    const { service, store } = setup();
    await person(store, "alice", "alice@example.com");
    await service.saveProvider(provider());
    await service.resolveOidcLogin("okta", identity());
    expect(await service.removeProvider("okta")).toBe(true);
    expect(await service.provider("okta")).toBeUndefined();

    await service.saveProvider(provider());
    // The old link is gone, so this is a fresh link rather than an inherited one.
    const resolved = await service.resolveOidcLogin("okta", identity());
    expect(resolved.linked).toBe(true);
    expect(await store.users.list()).toHaveLength(1);
  });
});
