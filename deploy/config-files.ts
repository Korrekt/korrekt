/**
 * The two configuration files the container writes at boot.
 *
 * They are generated, not shipped, because both depend on the public URL and on the
 * key generated on first boot. Neither is an operator surface: a hand edit is
 * overwritten on the next start, and the version that produced it is the image's.
 */

import { PORTS } from "./environment";

/** A TOML basic string. The PEM carries newlines, and `$` would start an expansion. */
export function tomlString(value: string): string {
  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    // `$$` is how TOML's expansion spells a literal `$`; the replacer is a function
    // because `$$` in a replacement string means one `$`.
    .replace(/\$/g, () => "$$")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");
  return `"${escaped}"`;
}

export interface EnrouteInput {
  dataDir: string;
  /** Exactly the string the app verifies against (rule 5). */
  hooksUrl: string;
  signingKeyPem: string;
}

export function enrouteConfig(input: EnrouteInput): string {
  const objects = `file://${input.dataDir}/enroute/objects`;
  const nodeDir = `${input.dataDir}/enroute/data`;
  return `# Written by the container at every boot. An edit is overwritten.
[bucket]
uri = ${tomlString(objects)}

[node]
role = "both"
data_dir = ${tomlString(nodeDir)}
internal_listen = ${tomlString(`127.0.0.1:${PORTS.internal}`)}

[listen]
git = ${tomlString(`127.0.0.1:${PORTS.git}`)}
api = ${tomlString(`127.0.0.1:${PORTS.grpc}`)}

[hooks]
enabled = ["authorize", "visible_refs", "pre_receive", "post_receive"]
endpoint_url = ${tomlString(input.hooksUrl)}
signing_key = ${tomlString(input.signingKeyPem)}

[git]
# A push never creates a repository (rule 11); only the API does.
create_on_push = false
allow_private_remotes = false
`;
}

export interface CaddyInput {
  /** The origin an operator typed, which is also Caddy's site address. */
  publicUrl: string;
  tlsEmail?: string;
}

export function caddyConfig(input: CaddyInput): string {
  // `admin off` closes the local admin API, which nothing in the container uses.
  // `skip_install_trust` keeps Caddy from writing its local CA into the container's
  // trust store: the only client that could use it is outside anyway.
  const global = ["admin off", "skip_install_trust", "grace_period 5s"];
  if (input.tlsEmail) global.push(`email ${input.tlsEmail}`);
  return `# Written by the container at every boot. An edit is overwritten.
{
\t${global.join("\n\t")}
}

${input.publicUrl} {
\tencode zstd gzip

\thandle /api/* {
\t\treverse_proxy 127.0.0.1:${PORTS.app}
\t}

\t@git path_regexp git ^/.+/(info/refs|git-upload-pack|git-receive-pack)$
\thandle @git {
\t\treverse_proxy 127.0.0.1:${PORTS.git}
\t}

\thandle {
\t\treverse_proxy 127.0.0.1:${PORTS.app}
\t}
}
`;
}

/** The environment every child gets: the operator's, with the internal fields replaced. */
export function childEnvironment(input: {
  base: Record<string, string | undefined>;
  publicUrl: string;
  host: string;
  dataDir: string;
  hooksUrl: string;
  hookPublicKeyPath: string;
  appPort?: number;
}): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    ...input.base,
    NODE_ENV: "production",
    PORT: String(input.appPort ?? PORTS.app),
    // Loopback: the proxy is the only thing that may answer a client (rule 2's spirit).
    KORREKT_BIND: "127.0.0.1",
    KORREKT_PUBLIC_URL: input.publicUrl,
    // One hostname serves the pages and the API, which is what a single-origin
    // deployment needs and what `gh` derives `/api/v3` from.
    KORREKT_API_HOST: input.host,
    KORREKT_STORE_URL: `http://127.0.0.1:${PORTS.store}`,
    KORREKT_DATA_DIR: `${input.dataDir}/app`,
    KORREKT_GIT_URL: `http://127.0.0.1:${PORTS.git}`,
    ENROUTE_GRPC: `127.0.0.1:${PORTS.grpc}`,
    ENROUTE_HOOKS_URL: input.hooksUrl,
    ENROUTE_HOOK_PUBKEY: input.hookPublicKeyPath,
  };
  // A reload script has no business in a served page.
  delete env.KORREKT_LIVE_RELOAD;
  return env;
}
