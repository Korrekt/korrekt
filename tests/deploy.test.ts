import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { childEnvironment, caddyConfig, enrouteConfig, tomlString } from "../deploy/config-files";
import { ConfigError, PORTS, readDeployment } from "../deploy/environment";
import { ensureSecrets } from "../deploy/secrets";

const root = join(import.meta.dir, "..");

function read(path: string): string {
  return readFileSync(join(root, path), "utf8");
}

function der(pem: string): Uint8Array {
  const body = pem
    .replace(/-----BEGIN [^-]+-----/, "")
    .replace(/-----END [^-]+-----/, "")
    .replace(/\s+/g, "");
  return new Uint8Array(Buffer.from(body, "base64"));
}

describe("the image's pins", () => {
  const compose = read("compose.yaml");
  const dockerfile = read("deploy/Dockerfile");

  function pin(name: string): string {
    const match = new RegExp(`^ARG ${name}=(\\S+)$`, "m").exec(dockerfile);
    expect(match).not.toBeNull();
    return match?.[1] ?? "";
  }

  test("Enroute is the release compose.yaml names", () => {
    const image = /ghcr\.io\/enroute-sh\/enroute:(\S+)/.exec(compose);
    expect(image).not.toBeNull();
    expect(pin("ENROUTE_VERSION")).toBe(image?.[1] ?? "");
  });

  test("rqlite is the release compose.yaml names", () => {
    const image = /rqlite\/rqlite:(\S+)/.exec(compose);
    expect(image).not.toBeNull();
    expect(pin("RQLITE_VERSION")).toBe(image?.[1] ?? "");
  });

  test("the Dockerfile names a version, never a floating tag", () => {
    expect(dockerfile).not.toMatch(/:latest\b/);
    for (const name of ["BUN_VERSION", "ENROUTE_VERSION", "RQLITE_VERSION", "CADDY_VERSION"]) {
      expect(pin(name)).toMatch(/^\d+\.\d+/);
    }
  });

  test("the runner image runs the same Bun as the forge", () => {
    const runnerPin = /^ARG BUN_VERSION=(\S+)$/m.exec(read("Dockerfile"));
    expect(runnerPin).not.toBeNull();
    expect(pin("BUN_VERSION")).toBe(runnerPin?.[1] ?? "");
  });

  test("CI runs the Bun the images carry", () => {
    for (const workflow of ["ci.yaml", "image.yaml"]) {
      const used = /bun-version:\s*(\S+)/.exec(read(`.github/workflows/${workflow}`));
      expect({ workflow, version: used?.[1] }).toMatchObject({
        version: pin("BUN_VERSION"),
      });
    }
  });

  test("only the proxy's ports are published", () => {
    expect(dockerfile).toMatch(/^EXPOSE 80 443$/m);
    expect(dockerfile).not.toMatch(/^EXPOSE .*\b(8080|50051|4001|3000)\b/m);
  });
});

describe("the user the images run as", () => {
  const forge = read("deploy/Dockerfile");
  const worker = read("Dockerfile");

  function finalUser(text: string): string | undefined {
    return [...text.matchAll(/^USER\s+(\S+)\s*$/gm)].at(-1)?.[1];
  }

  function uid(text: string): string | undefined {
    return /useradd --uid (\d+)/.exec(text)?.[1];
  }

  test("the forge image runs as a named user, never root", () => {
    expect(finalUser(forge)).toBe("korrekt");
    expect(finalUser(forge)).not.toMatch(/^(root|0)(:|$)/);
  });

  test("the runner image runs as the same user", () => {
    expect(finalUser(worker)).toBe("korrekt");
  });

  test("both create the user with one uid, so a volume has one owner", () => {
    expect(uid(forge)).toBeDefined();
    expect(uid(worker)).toBe(uid(forge));
  });
});

describe("KORREKT_PUBLIC_URL", () => {
  test("is required", () => {
    expect(() => readDeployment({})).toThrow(ConfigError);
  });

  test("must be an origin", () => {
    expect(() => readDeployment({ KORREKT_PUBLIC_URL: "https://git.example.com/sub" })).toThrow(
      ConfigError,
    );
    expect(() => readDeployment({ KORREKT_PUBLIC_URL: "ftp://git.example.com" })).toThrow(
      ConfigError,
    );
    expect(() => readDeployment({ KORREKT_PUBLIC_URL: "git.example.com" })).toThrow(ConfigError);
  });

  test("carries the scheme, the host and the port the proxy listens on", () => {
    const https = readDeployment({ KORREKT_PUBLIC_URL: "https://git.example.com/" });
    expect(https).toMatchObject({
      publicUrl: "https://git.example.com",
      host: "git.example.com",
      secure: true,
      port: 443,
      dataDir: "/data",
    });

    const http = readDeployment({ KORREKT_PUBLIC_URL: "http://localhost:8080" });
    expect(http).toMatchObject({ host: "localhost", secure: false, port: 8080 });
  });

  test("a trailing slash on the volume does not double up the paths", () => {
    expect(
      readDeployment({ KORREKT_PUBLIC_URL: "https://a.example", KORREKT_DATA_DIR: "/srv/" })
        .dataDir,
    ).toBe("/srv");
  });

  test("the ACME contact cannot end a Caddyfile directive", () => {
    expect(() =>
      readDeployment({
        KORREKT_PUBLIC_URL: "https://a.example",
        KORREKT_TLS_EMAIL: "a b@example",
      }),
    ).toThrow(ConfigError);
    expect(
      readDeployment({ KORREKT_PUBLIC_URL: "https://a.example", KORREKT_TLS_EMAIL: "ops@example" })
        .tlsEmail,
    ).toBe("ops@example");
  });
});

describe("the generated Enroute configuration", () => {
  const hooksUrl = `http://127.0.0.1:${PORTS.app}/api/enroute/hooks`;
  const toml = enrouteConfig({
    dataDir: "/data",
    hooksUrl,
    signingKeyPem: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n",
  });

  test("turns every policy hook on", () => {
    expect(toml).toContain(
      'enabled = ["authorize", "visible_refs", "pre_receive", "post_receive"]',
    );
  });

  test("a push cannot create a repository (rule 11)", () => {
    expect(toml).toContain("create_on_push = false");
    expect(toml).toContain("allow_private_remotes = false");
  });

  test("binds Git and the API to loopback only (rule 2)", () => {
    expect(toml).toContain(`git = "127.0.0.1:${PORTS.git}"`);
    expect(toml).toContain(`api = "127.0.0.1:${PORTS.grpc}"`);
    expect(toml).not.toContain("0.0.0.0");
  });

  test("the signing key is one TOML line, not three", () => {
    const line = toml.split("\n").find((entry) => entry.startsWith("signing_key = "));
    expect(line).toContain("\\n");
    expect(line).not.toContain("BEGIN PRIVATE KEY-----\n");
  });
});

describe("the generated Caddyfile", () => {
  test("serves one origin, with Git, the API and the pages kept apart", () => {
    const caddy = caddyConfig({ publicUrl: "https://git.example.com" });
    expect(caddy).toContain("admin off");
    expect(caddy).toContain("https://git.example.com {");
    expect(caddy).toContain("handle /api/* {");
    expect(caddy).toContain(`reverse_proxy 127.0.0.1:${PORTS.app}`);
    expect(caddy).toContain(`reverse_proxy 127.0.0.1:${PORTS.git}`);
    expect(caddy).toContain("info/refs|git-upload-pack|git-receive-pack");
  });

  test("an http origin is served as typed, so a TLS proxy can sit in front", () => {
    const caddy = caddyConfig({ publicUrl: "http://localhost:8080" });
    expect(caddy).toContain("http://localhost:8080 {");
    expect(caddy).not.toContain("email");
  });

  test("the ACME contact is optional", () => {
    expect(caddyConfig({ publicUrl: "https://a.example", tlsEmail: "ops@a.example" })).toContain(
      "email ops@a.example",
    );
  });
});

describe("the environment the app gets", () => {
  const env = childEnvironment({
    base: {
      ENROUTE_HOOKS_URL: "http://somewhere-else/api/enroute/hooks",
      KORREKT_LIVE_RELOAD: "1",
      KORREKT_SMTP_URL: "smtp://relay:587",
    },
    publicUrl: "https://git.example.com",
    host: "git.example.com",
    dataDir: "/data",
    hooksUrl: `http://127.0.0.1:${PORTS.app}/api/enroute/hooks`,
    hookPublicKeyPath: "/data/secrets/hooks-signing-key.pub.pem",
  });

  test("the hook URL is ours, byte for byte (rule 5)", () => {
    expect(env.ENROUTE_HOOKS_URL).toBe(`http://127.0.0.1:${PORTS.app}/api/enroute/hooks`);
  });

  test("the app cannot be reached except through the proxy", () => {
    expect(env.KORREKT_BIND).toBe("127.0.0.1");
    expect(env.PORT).toBe(String(PORTS.app));
  });

  test("one origin is the page host and the API host", () => {
    expect(env.KORREKT_PUBLIC_URL).toBe("https://git.example.com");
    expect(env.KORREKT_API_HOST).toBe("git.example.com");
  });

  test("the operator's own settings survive, the development ones do not", () => {
    expect(env.KORREKT_SMTP_URL).toBe("smtp://relay:587");
    expect(env.KORREKT_LIVE_RELOAD).toBeUndefined();
    expect(env.NODE_ENV).toBe("production");
  });
});

describe("the secrets on the volume", () => {
  test("are created once, owner-only, and the hook keypair verifies", async () => {
    const dir = mkdtempSync(join(tmpdir(), "korrekt-deploy-"));
    try {
      const first = await ensureSecrets(dir, {});
      const second = await ensureSecrets(dir, {});

      expect(second.tokenSecret).toBe(first.tokenSecret);
      expect(second.sessionSecret).toBe(first.sessionSecret);
      expect(second.hooksPrivatePem).toBe(first.hooksPrivatePem);
      expect(second.hooksPublicPem).toBe(first.hooksPublicPem);

      const mode = statSync(join(dir, "secrets/token-secret")).mode & 0o777;
      expect(mode).toBe(0o600);

      const privateKey = await crypto.subtle.importKey(
        "pkcs8",
        der(first.hooksPrivatePem) as unknown as ArrayBuffer,
        { name: "Ed25519" },
        false,
        ["sign"],
      );
      const publicKey = await crypto.subtle.importKey(
        "spki",
        der(first.hooksPublicPem) as unknown as ArrayBuffer,
        { name: "Ed25519" },
        false,
        ["verify"],
      );
      const body = new TextEncoder().encode('{"hook":"authorize"}');
      const signature = await crypto.subtle.sign({ name: "Ed25519" }, privateKey, body);
      expect(await crypto.subtle.verify({ name: "Ed25519" }, publicKey, signature, body)).toBe(
        true,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("tomlString", () => {
  test("escapes what TOML would otherwise read as syntax or expansion", () => {
    expect(tomlString('a"b\\c')).toBe('"a\\"b\\\\c"');
    expect(tomlString("a\nb")).toBe('"a\\nb"');
    expect(tomlString("$HOME")).toBe('"$$HOME"');
  });
});
