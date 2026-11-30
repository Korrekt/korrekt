/**
 * The entrypoint of the single image (0116).
 *
 * An operator runs one container and names one address. Everything under it — the Git
 * substrate, the store, the proxy — is started here, in the order that lets each one
 * depend on the last, and stopped together when the container is told to stop.
 */

import { readFileSync, writeFileSync } from "node:fs";

import { createLogger, type LogLevel } from "../src/lib/logger";
import { mintBootstrapToken } from "./bootstrap";
import { caddyConfig, childEnvironment, enrouteConfig } from "./config-files";
import { PORTS, layout, readDeployment } from "./environment";
import { ensureSecrets } from "./secrets";
import { createSupervisor } from "./supervise";
import { waitForHttp } from "./wait";

const LEVELS = new Set(["debug", "info", "warn", "error"]);

function logLevel(): LogLevel {
  const value = process.env.KORREKT_LOG_LEVEL ?? "info";
  return (LEVELS.has(value) ? value : "info") as LogLevel;
}

const log = createLogger({
  name: "container",
  level: logLevel(),
  format: process.env.KORREKT_LOG_FORMAT === "text" ? "text" : "json",
});

/** A readiness gate that gives up as soon as the container is told to stop. */
class Stopped extends Error {}

function versions(): Record<string, string> | undefined {
  try {
    return JSON.parse(readFileSync("/etc/korrekt/versions.json", "utf8")) as Record<string, string>;
  } catch {
    return undefined;
  }
}

async function main(): Promise<number> {
  let deployment;
  try {
    deployment = readDeployment();
  } catch (error) {
    log.error("a setting is missing or wrong", {
      error: error instanceof Error ? error.message : String(error),
    });
    return 2;
  }

  const paths = layout(deployment.dataDir);
  const secrets = await ensureSecrets(deployment.dataDir);

  // Enroute signs this exact string and the app verifies this exact string (rule 5).
  const hooksUrl = `http://127.0.0.1:${PORTS.app}/api/enroute/hooks`;

  writeFileSync(
    paths.enrouteConfig,
    enrouteConfig({
      dataDir: deployment.dataDir,
      hooksUrl,
      signingKeyPem: secrets.hooksPrivatePem,
    }),
    { mode: 0o600 },
  );
  writeFileSync(
    paths.caddyfile,
    caddyConfig({
      publicUrl: deployment.publicUrl,
      ...(deployment.tlsEmail ? { tlsEmail: deployment.tlsEmail } : {}),
    }),
    { mode: 0o644 },
  );

  const base = childEnvironment({
    base: process.env,
    publicUrl: deployment.publicUrl,
    host: deployment.host,
    dataDir: deployment.dataDir,
    hooksUrl,
    hookPublicKeyPath: `${paths.secrets}/hooks-signing-key.pub.pem`,
  });
  const appEnv = {
    ...base,
    KORREKT_TOKEN_SECRET: secrets.tokenSecret,
    KORREKT_SESSION_SECRET: secrets.sessionSecret,
    KORREKT_OIDC_SIGNING_KEY: secrets.oidcPrivatePem,
  };

  log.info("starting", {
    publicUrl: deployment.publicUrl,
    dataDir: deployment.dataDir,
    secure: deployment.secure,
    ...(versions() ? { components: versions() } : {}),
  });

  const supervisor = createSupervisor({ log });
  const gate = async (input: Parameters<typeof waitForHttp>[0]): Promise<void> => {
    await Promise.race([
      waitForHttp(input),
      supervisor.done.then(() => {
        throw new Stopped();
      }),
    ]);
  };

  try {
    supervisor.start({
      name: "store",
      cmd: [
        "rqlited",
        "-node-id",
        "1",
        "-http-addr",
        `127.0.0.1:${PORTS.store}`,
        "-raft-addr",
        `127.0.0.1:${PORTS.raft}`,
        paths.rqlite,
      ],
      env: base,
    });
    await gate({
      url: `http://127.0.0.1:${PORTS.store}/readyz`,
      label: "the store",
      timeoutMs: 90_000,
    });

    supervisor.start({
      name: "git",
      cmd: ["enroute", "--config", `file://${paths.enrouteConfig}`],
      env: base,
    });
    await gate({
      url: `http://127.0.0.1:${PORTS.internal}/status`,
      label: "the Git server",
      timeoutMs: 60_000,
    });

    supervisor.start({ name: "app", cmd: ["bun", "src/index.ts"], env: appEnv });
    await gate({
      url: `http://127.0.0.1:${PORTS.app}/healthz`,
      label: "the application",
      timeoutMs: 120_000,
    });

    supervisor.start({
      name: "proxy",
      cmd: ["caddy", "run", "--config", paths.caddyfile, "--adapter", "caddyfile"],
      env: {
        ...base,
        XDG_DATA_HOME: `${paths.caddy}/data`,
        XDG_CONFIG_HOME: `${paths.caddy}/config`,
      },
    });

    await mintBootstrapToken({ dataDir: deployment.dataDir, env: appEnv, log });
    log.info("ready", { publicUrl: deployment.publicUrl });
    return await supervisor.done;
  } catch (error) {
    if (error instanceof Stopped) return await supervisor.done;
    log.error("the container could not start", {
      error: error instanceof Error ? error.message : String(error),
    });
    await supervisor.stop();
    return 1;
  }
}

process.exit(await main());
