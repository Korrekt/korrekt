/**
 * The settings an operator owns in the single image.
 *
 * Everything else the container runs — Enroute, the store, the proxy — is ours, is
 * named in one place, and is not configurable. A substrate upgraded on its own can
 * change a storage format underneath the app that reads it, so the image tag is the
 * only upgrade unit (0116).
 */

/**
 * Ports inside the container.
 *
 * All but the proxy bind loopback. They sit high on purpose: the operator chooses the
 * public port from `KORREKT_PUBLIC_URL`, and a public port that collided with an
 * internal one would take the proxy down on the first start.
 */
export const PORTS = {
  app: 13_000,
  git: 18_080,
  grpc: 15_051,
  internal: 17_400,
  store: 14_001,
  raft: 14_002,
} as const;

export interface Deployment {
  /** The browser-visible origin, without a trailing slash. */
  publicUrl: string;
  /** The same origin's host, which is also the API host (one hostname, one deployment). */
  host: string;
  /** TLS is Caddy's job when the URL says so; `http://` means a proxy already in front. */
  secure: boolean;
  /** The port the proxy listens on, taken from the URL. */
  port: number;
  /** One volume. Store, objects, uploads, certificates and secrets all live here. */
  dataDir: string;
  /** ACME account contact. Optional, but Let's Encrypt asks for one. */
  tlsEmail?: string;
}

export class ConfigError extends Error {}

export function readDeployment(env: Record<string, string | undefined> = process.env): Deployment {
  const raw = env.KORREKT_PUBLIC_URL?.trim();
  if (!raw) {
    throw new ConfigError(
      "KORREKT_PUBLIC_URL is required, for example https://git.example.com. " +
        "It is the address people type, and every clone URL and cookie is built from it.",
    );
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(`KORREKT_PUBLIC_URL is not a URL: ${raw}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new ConfigError(
      `KORREKT_PUBLIC_URL must start with https:// or http://, not ${url.protocol}`,
    );
  }
  // A path would be a second routing rule for Git, which reads the repository key from
  // the URL path. One origin, no exceptions.
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
    throw new ConfigError(
      "KORREKT_PUBLIC_URL must be an origin without a path, query or fragment.",
    );
  }

  const secure = url.protocol === "https:";
  const port = url.port ? Number(url.port) : secure ? 443 : 80;
  const tlsEmail = env.KORREKT_TLS_EMAIL?.trim();
  // It is written into the generated Caddyfile, so it may not carry anything that
  // could end the directive.
  if (tlsEmail && !/^[^@\s]+@[^@\s]+$/.test(tlsEmail)) {
    throw new ConfigError(`KORREKT_TLS_EMAIL is not an email address: ${tlsEmail}`);
  }
  const dataDir = (env.KORREKT_DATA_DIR?.trim() || "/data").replace(/\/+$/, "");

  return {
    publicUrl: url.origin,
    host: url.hostname,
    secure,
    port,
    dataDir,
    ...(tlsEmail ? { tlsEmail } : {}),
  };
}

/** Where the generated files and the state live inside {@link Deployment.dataDir}. */
export function layout(dataDir: string) {
  return {
    app: `${dataDir}/app`,
    enrouteObjects: `${dataDir}/enroute/objects`,
    enrouteData: `${dataDir}/enroute/data`,
    enrouteConfig: `${dataDir}/enroute/enroute.toml`,
    rqlite: `${dataDir}/rqlite`,
    caddy: `${dataDir}/caddy`,
    caddyfile: `${dataDir}/caddy/Caddyfile`,
    secrets: `${dataDir}/secrets`,
  };
}
