/** Identity providers: their records, the OIDC login resolution and the client per provider. */

import { createOidcService, type OidcIdentity, type OidcService } from "../../auth/oidc";
import type { UserRecord } from "../../store/types";
import type { ProviderRecord } from "../store";
import type { IdentityService, OidcResolution, ProviderInput, ProviderView } from "./types";
import type { ServiceContext } from "./context";
import { IdentityError } from "./errors";
import { canonicalEmail } from "./codes";

export function providerMethods(
  ctx: ServiceContext,
): Pick<
  IdentityService,
  | "listProviders"
  | "provider"
  | "saveProvider"
  | "removeProvider"
  | "ensureLegacyProvider"
  | "resolveOidcLogin"
  | "oidcFor"
> {
  const { store, identity, now, options, audit } = ctx;

  function providerView(record: ProviderRecord): ProviderView {
    return {
      id: record.id,
      name: record.name,
      issuer: record.issuer,
      clientId: record.clientId,
      hasSecret: typeof record.clientSecret === "string" && record.clientSecret !== "",
      groupsClaim: record.groupsClaim,
      groupMapping: { ...record.groupMapping },
      unmappedGroups: record.unmappedGroups,
      autoProvision: record.autoProvision,
      autoLink: record.autoLink,
      enabled: record.enabled,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  async function findAccountByVerifiedEmail(address: string): Promise<UserRecord | undefined> {
    const wanted = canonicalEmail(address);
    for (const user of await store.users.list()) {
      if (user.email && canonicalEmail(user.email) === wanted) return user;
      if (
        (user.emails ?? []).some(
          (entry) => entry.verified && canonicalEmail(entry.address) === wanted,
        )
      ) {
        return user;
      }
    }
    return undefined;
  }

  async function uniqueLogin(address: string): Promise<string> {
    const local = (address.split("@")[0] ?? "user")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 39);
    const base = local === "" ? "user" : local;
    for (let suffix = 0; suffix < 1_000; suffix += 1) {
      const candidate = suffix === 0 ? base : `${base}-${suffix + 1}`;
      if (!(await store.users.has(candidate))) return candidate;
    }
    throw new IdentityError("login_unavailable", 409);
  }

  async function groupsFor(provider: ProviderRecord, claims: string[]): Promise<string[]> {
    const groups = new Set<string>();
    for (const claim of claims) {
      const mapped = provider.groupMapping[claim];
      if (mapped !== undefined) {
        if (mapped !== "") groups.add(mapped);
        continue;
      }
      if (provider.unmappedGroups === "keep") groups.add(claim);
    }
    return [...groups];
  }

  async function resolveOidcLogin(
    providerId: string,
    tokenIdentity: OidcIdentity,
  ): Promise<OidcResolution> {
    const provider = await identity.getProvider(providerId);
    if (!provider) throw new IdentityError("unknown_provider", 404);
    if (!provider.enabled) throw new IdentityError("provider_disabled", 403);
    if (!tokenIdentity.sub) throw new IdentityError("no_subject", 401);

    const groups = await groupsFor(provider, tokenIdentity.groups);
    const existing = await identity.getLink(provider.id, tokenIdentity.sub);
    if (existing) return { login: existing.login, groups, created: false, linked: false };

    if (!tokenIdentity.email) {
      throw new IdentityError("email_required", 400, "provider asserted no email");
    }
    // Auto-linking is the dangerous half: an unverified address is a claim, not proof,
    // and linking on it would hand someone else's account to whoever controls the claim.
    if (tokenIdentity.emailVerified !== true) {
      throw new IdentityError("email_unverified", 403, "auto-link needs a verified email");
    }

    const address = canonicalEmail(tokenIdentity.email);
    const account = await findAccountByVerifiedEmail(address);

    if (account) {
      if (!provider.autoLink) {
        throw new IdentityError("link_disabled", 403, "provider may not link existing accounts");
      }
      await identity.putLink({
        providerId: provider.id,
        subject: tokenIdentity.sub,
        login: account.login,
        email: address,
        linkedAt: now(),
      });
      await audit("identity.link", {
        actor: { sub: `provider:${provider.id}`, login: account.login },
        target: account.login,
        detail: { provider: provider.id, created: false },
      });
      return { login: account.login, groups, created: false, linked: true };
    }

    if (!provider.autoProvision) {
      throw new IdentityError("provision_disabled", 403, "no account and auto-provision is off");
    }

    const login = await uniqueLogin(address);
    const at = now();
    const record: UserRecord = {
      id: login,
      version: 1,
      login,
      email: address,
      emails: [{ address, primary: true, verified: true, visibility: "private", addedAt: at }],
      updatedAt: at,
    };
    await store.users.put(record, 0);
    await identity.putLink({
      providerId: provider.id,
      subject: tokenIdentity.sub,
      login,
      email: address,
      linkedAt: at,
    });
    await audit("identity.link", {
      actor: { sub: `provider:${provider.id}`, login },
      target: login,
      detail: { provider: provider.id, created: true },
    });
    return { login, groups, created: true, linked: true };
  }

  return {
    async listProviders() {
      return (await identity.listProviders()).map(providerView);
    },

    async provider(id) {
      return identity.getProvider(id);
    },

    async saveProvider(input, actor) {
      const name = input.name.trim();
      if (name === "") throw new IdentityError("invalid_provider", 422, "name");
      const id = (input.id ?? name)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40);
      if (id === "") throw new IdentityError("invalid_provider", 422, "id");
      let issuer: URL;
      try {
        issuer = new URL(input.issuer);
      } catch {
        throw new IdentityError("invalid_provider", 422, "issuer");
      }
      if (issuer.protocol !== "https:" && issuer.protocol !== "http:") {
        throw new IdentityError("invalid_provider", 422, "issuer scheme");
      }
      if (input.clientId.trim() === "") {
        throw new IdentityError("invalid_provider", 422, "client id");
      }

      const at = now();
      const existing = await identity.getProvider(id);
      const secret =
        input.clientSecret === undefined
          ? existing?.clientSecret
          : input.clientSecret === null || input.clientSecret === ""
            ? undefined
            : input.clientSecret;
      const record: ProviderRecord = {
        id,
        name: name.slice(0, 80),
        issuer: issuer.toString().replace(/\/+$/, ""),
        clientId: input.clientId.trim(),
        ...(secret ? { clientSecret: secret } : {}),
        groupsClaim: (input.groupsClaim ?? existing?.groupsClaim ?? "groups").trim() || "groups",
        groupMapping: input.groupMapping ?? existing?.groupMapping ?? {},
        unmappedGroups: input.unmappedGroups ?? existing?.unmappedGroups ?? "keep",
        autoProvision: input.autoProvision ?? existing?.autoProvision ?? false,
        autoLink: input.autoLink ?? existing?.autoLink ?? true,
        enabled: input.enabled ?? existing?.enabled ?? true,
        ...(input.internalUrl === null
          ? {}
          : input.internalUrl
            ? { internalUrl: input.internalUrl }
            : existing?.internalUrl
              ? { internalUrl: existing.internalUrl }
              : {}),
        createdAt: existing?.createdAt ?? at,
        updatedAt: at,
        createdBy: existing?.createdBy ?? actor?.login ?? "",
      };
      await identity.putProvider(record);
      await audit("identity.provider", {
        actor: actor ?? null,
        target: id,
        detail: {
          created: !existing,
          enabled: record.enabled,
          autoProvision: record.autoProvision,
          autoLink: record.autoLink,
        },
      });
      return providerView(record);
    },

    async removeProvider(id, actor) {
      const removed = await identity.deleteProvider(id);
      if (removed) {
        await audit("identity.provider", {
          actor: actor ?? null,
          target: id,
          detail: { deleted: true },
        });
      }
      return removed;
    },

    async ensureLegacyProvider(input) {
      const existing = await identity.getProvider("default");
      if (existing) return existing;
      if (!input.issuer || !input.clientId) return undefined;
      // Only when no provider row exists: a deployment that has moved to rows must
      // not have the environment's single provider reappear behind its back.
      if ((await identity.listProviders()).length > 0) return undefined;
      const at = now();
      const record: ProviderRecord = {
        id: "default",
        name: "Single sign-on",
        issuer: input.issuer.replace(/\/+$/, ""),
        clientId: input.clientId,
        ...(input.clientSecret ? { clientSecret: input.clientSecret } : {}),
        groupsClaim: input.groupsClaim ?? "groups",
        groupMapping: {},
        unmappedGroups: "keep",
        autoProvision: false,
        autoLink: true,
        enabled: true,
        ...(input.internalUrl ? { internalUrl: input.internalUrl } : {}),
        createdAt: at,
        updatedAt: at,
        createdBy: "",
      };
      await identity.putProvider(record);
      return record;
    },

    async resolveOidcLogin(providerId, tokenIdentity) {
      return resolveOidcLogin(providerId, tokenIdentity);
    },

    oidcFor(provider) {
      return createOidcService({
        issuer: provider.issuer,
        clientId: provider.clientId,
        clientSecret: provider.clientSecret,
        groupsClaim: provider.groupsClaim,
        publicUrl: options.publicUrl,
        redirectUri: `${options.publicUrl.replace(/\/+$/, "")}/auth/oidc/${provider.id}/callback`,
        ...(provider.internalUrl
          ? { internalUrl: provider.internalUrl }
          : options.oidc?.internalUrl
            ? { internalUrl: options.oidc.internalUrl }
            : {}),
        now: () => now(),
        ...(options.oidc?.fetch ? { fetch: options.oidc.fetch } : {}),
      });
    },
  };
}
