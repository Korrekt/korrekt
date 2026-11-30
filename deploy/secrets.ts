/**
 * The volume layout and the secrets generated on first boot.
 *
 * An operator should not have to mint anything before the forge answers. Secrets are
 * created once, kept on the volume with owner-only permissions, and reused on every
 * later boot, so a restart never invalidates a session, a runner token or a hook.
 */

import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

import { layout } from "./environment";

export interface Secrets {
  /** Signs runner tokens and CI job capabilities. Not the hook key. */
  tokenSecret: string;
  /** Encrypts the session cookie and signs webhook payloads. */
  sessionSecret: string;
  /** Enroute signs each hook with this; embedded in the generated configuration. */
  hooksPrivatePem: string;
  /** The app verifies with this. SPKI PEM, never leaves the volume. */
  hooksPublicPem: string;
  /** Signs CI job identity tokens (0047), so a pipeline can prove who it is. */
  oidcPrivatePem: string;
}

export function ensureLayout(dataDir: string): void {
  for (const dir of [
    `${dataDir}/app`,
    `${dataDir}/enroute/objects`,
    `${dataDir}/enroute/data`,
    `${dataDir}/rqlite`,
    `${dataDir}/caddy/data`,
    `${dataDir}/caddy/config`,
    `${dataDir}/secrets`,
  ]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
}

function read(path: string): string | undefined {
  try {
    const value = readFileSync(path, "utf8").trim();
    return value === "" ? undefined : value;
  } catch {
    return undefined;
  }
}

/** PEMs keep one trailing newline, so the value written and the value read agree. */
function readPem(path: string): string | undefined {
  try {
    const value = readFileSync(path, "utf8").replace(/\s+$/, "");
    return value === "" ? undefined : `${value}\n`;
  } catch {
    return undefined;
  }
}

function write(path: string, value: string): void {
  writeFileSync(path, value.endsWith("\n") ? value : `${value}\n`, { mode: 0o600 });
}

function randomSecret(): string {
  return randomBytes(32).toString("base64");
}

function pem(label: string, der: Uint8Array): string {
  const body =
    Buffer.from(der)
      .toString("base64")
      .match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${body.join("\n")}\n-----END ${label}-----\n`;
}

function der(pemText: string): Uint8Array {
  const body = pemText
    .replace(/-----BEGIN [^-]+-----/, "")
    .replace(/-----END [^-]+-----/, "")
    .replace(/\s+/g, "");
  return new Uint8Array(Buffer.from(body, "base64"));
}

async function generateEd25519(): Promise<{ privatePem: string; publicPem: string }> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as unknown as CryptoKeyPair;
  const [privateDer, publicDer] = await Promise.all([
    crypto.subtle.exportKey("pkcs8", pair.privateKey),
    crypto.subtle.exportKey("spki", pair.publicKey),
  ]);
  return {
    privatePem: pem("PRIVATE KEY", new Uint8Array(privateDer)),
    publicPem: pem("PUBLIC KEY", new Uint8Array(publicDer)),
  };
}

async function publicFromPrivate(privatePem: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "pkcs8",
    der(privatePem) as unknown as ArrayBuffer,
    { name: "Ed25519" },
    true,
    ["sign"],
  );
  const publicDer = await crypto.subtle.exportKey("spki", key);
  return pem("PUBLIC KEY", new Uint8Array(publicDer));
}

/** Reuse the private half if it exists: rotating it would invalidate every hook in flight. */
async function keyPair(
  privatePath: string,
  publicPath: string,
): Promise<{ privatePem: string; publicPem: string }> {
  const existing = readPem(privatePath);
  if (existing) {
    const publicPem = readPem(publicPath) ?? (await publicFromPrivate(existing));
    write(publicPath, publicPem);
    return { privatePem: existing, publicPem };
  }
  const pair = await generateEd25519();
  write(privatePath, pair.privatePem);
  write(publicPath, pair.publicPem);
  return pair;
}

export async function ensureSecrets(
  dataDir: string,
  env: Record<string, string | undefined> = process.env,
): Promise<Secrets> {
  const paths = layout(dataDir);
  ensureLayout(dataDir);

  const tokenFromEnv = env.KORREKT_TOKEN_SECRET?.trim();
  const tokenSecret = tokenFromEnv || read(`${paths.secrets}/token-secret`) || randomSecret();
  if (!tokenFromEnv) write(`${paths.secrets}/token-secret`, tokenSecret);

  const sessionFromEnv = env.KORREKT_SESSION_SECRET?.trim();
  const sessionSecret = sessionFromEnv || read(`${paths.secrets}/session-secret`) || randomSecret();
  if (!sessionFromEnv) write(`${paths.secrets}/session-secret`, sessionSecret);

  const hooks = await keyPair(
    `${paths.secrets}/hooks-signing-key.pem`,
    `${paths.secrets}/hooks-signing-key.pub.pem`,
  );
  const oidcPrivatePem =
    env.KORREKT_OIDC_SIGNING_KEY?.trim() ||
    (
      await keyPair(
        `${paths.secrets}/oidc-signing-key.pem`,
        `${paths.secrets}/oidc-signing-key.pub.pem`,
      )
    ).privatePem;

  return {
    tokenSecret,
    sessionSecret,
    hooksPrivatePem: hooks.privatePem,
    hooksPublicPem: hooks.publicPem,
    oidcPrivatePem,
  };
}
