import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { ACCESS_TOKEN_SCOPES, mintAccessToken } from "../../auth/access-token";
import {
  DEVICE_CODE_INTERVAL_SECONDS,
  DEVICE_CODE_TTL_SECONDS,
  newDeviceCode,
  newUserCode,
  normaliseUserCode,
} from "../../auth/device";
import { mintToken } from "../../enroute/hooks/token";
import { DevicePage } from "../pages";
import { auditWeb } from "../runtime/audit-web";
import type { DeviceCodeRecord } from "../../store/types";

export function registerLoginDevice(web: Hono, rt: WebRuntime): void {
  const { deps, viewer, tokenRegistry, sessionClaims, readDeviceBody, pruneDeviceCodes } = rt;
  web.post("/login/device/code", async (c) => {
    if (!deps.tokenSecret) {
      return c.json(
        { error: "server_error", error_description: "No token secret is configured." },
        500,
      );
    }

    const body = await readDeviceBody(c);
    await pruneDeviceCodes();

    const now = deps.now();
    const record: DeviceCodeRecord = {
      id: crypto.randomUUID(),
      version: 1,
      deviceCode: newDeviceCode(),
      userCode: newUserCode(),
      clientId: String(body.client_id ?? ""),
      scope: String(body.scope ?? "repo read:org"),
      status: "pending",
      expiresAt: now + DEVICE_CODE_TTL_SECONDS,
      interval: DEVICE_CODE_INTERVAL_SECONDS,
      createdAt: now,
    };
    await deps.deps.store.deviceCodes.put(record, 0);

    return c.json({
      device_code: record.deviceCode,
      user_code: record.userCode,
      verification_uri: `${deps.publicUrl}/login/device`,
      expires_in: DEVICE_CODE_TTL_SECONDS,
      interval: DEVICE_CODE_INTERVAL_SECONDS,
    });
  });

  web.post("/login/oauth/access_token", async (c) => {
    const body = await readDeviceBody(c);
    if (body.grant_type !== "urn:ietf:params:oauth:grant-type:device_code") {
      return c.json({ error: "unsupported_grant_type" });
    }

    const code = String(body.device_code ?? "");
    const record = (await deps.deps.store.deviceCodes.list()).find(
      (candidate) => candidate.deviceCode === code,
    );
    if (!record) return c.json({ error: "invalid_grant" });
    if (record.expiresAt <= deps.now()) return c.json({ error: "expired_token" });
    if (record.status === "denied") return c.json({ error: "access_denied" });
    if (record.status !== "approved" || !record.token) {
      // The client polls again; `interval` from the code response is the delay.
      return c.json({ error: "authorization_pending" });
    }

    // Idempotent until expiry: a dropped response must not brick the login, and only the
    // client holding the device code can ask.
    return c.json({
      access_token: record.token,
      token_type: "bearer",
      scope: record.scope,
    });
  });

  web.get("/login/device", async (c) => {
    const login = await viewer(c);
    const userCode = normaliseUserCode(c.req.query("user_code") ?? "");
    return c.render(
      <DevicePage
        login={login}
        userCode={userCode}
        next={`/login/device${userCode ? `?user_code=${encodeURIComponent(userCode)}` : ""}`}
      />,
      { title: "Connect a device", viewer: login ? { login } : null },
    );
  });

  web.post("/login/device", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login?next=%2Flogin%2Fdevice", 303);

    const form = await c.req.parseBody();
    // Eight boxes are the form; `user_code` stays accepted for scripts and old links.
    const boxes = [1, 2, 3, 4, 5, 6, 7, 8].map((index) => String(form[`c${index}`] ?? "")).join("");
    const userCode = normaliseUserCode(boxes || String(form.user_code ?? ""));
    const record = (await deps.deps.store.deviceCodes.list()).find(
      (candidate) =>
        candidate.userCode === userCode &&
        candidate.status === "pending" &&
        candidate.expiresAt > deps.now(),
    );

    if (!record) {
      return c.render(
        <DevicePage
          login={claims.login}
          userCode={userCode}
          error="That code is not waiting for approval. Check it and try again."
        />,
        { title: "Connect a device", viewer: { login: claims.login } },
      );
    }

    // A device login ends in the same credential the Access tokens page mints (0067). The
    // plaintext waits on the device-code row, which is the one-time delivery channel and is
    // pruned an hour after expiry; the registry itself keeps only the hash.
    const now = deps.now();
    const registry = tokenRegistry();
    let token: string | undefined;
    let tokenId: string | undefined;
    let tokenName: string | undefined;

    if (registry) {
      const minted = mintAccessToken({
        name: `device: ${record.clientId || "unknown client"}`.slice(0, 80),
        sub: claims.sub,
        login: claims.login,
        groups: claims.groups,
        scopes: ACCESS_TOKEN_SCOPES,
        now,
        expiresAt: now + 90 * 86_400,
      });
      await registry.create(minted.record, minted.hash);
      token = minted.token;
      tokenId = minted.record.id;
      tokenName = minted.record.name;
    } else {
      // A store with no registry has nowhere to keep a row; the signed claim is the only
      // credential such a deployment can issue. Production always has the registry (0067).
      token = deps.tokenSecret
        ? mintToken(
            {
              sub: claims.sub,
              login: claims.login,
              groups: claims.groups,
              exp: now + 90 * 86_400,
              iat: now,
              jti: crypto.randomUUID(),
            },
            deps.tokenSecret,
          )
        : undefined;
    }

    if (!token) {
      return c.render(
        <DevicePage
          login={claims.login}
          error="This installation cannot issue tokens: no token registry and no token secret."
        />,
        { title: "Connect a device", viewer: { login: claims.login } },
      );
    }

    await deps.deps.store.deviceCodes.put(
      {
        ...record,
        status: "approved",
        token,
        login: claims.login,
        version: record.version + 1,
      },
      record.version,
    );

    await auditWeb(c, deps, {
      action: "device.approve",
      claims,
      target: record.clientId || "device",
      detail: {
        client_id: record.clientId,
        ...(tokenId ? { id: tokenId } : {}),
        ...(tokenName ? { name: tokenName } : {}),
      },
    });
    return c.render(<DevicePage login={claims.login} approved />, {
      title: "Device approved",
      viewer: { login: claims.login },
    });
  });
}
