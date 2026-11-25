export interface ImportArgs {
  from: string;
  token?: string;
  repository: string;
  owner?: string;
  users?: string;
  gitUser?: string;
  dryRun: boolean;
  /** Create the owning group when the source owner is an organisation. */
  createOwner?: boolean;
  /** A Korrekt login to administer that group, when the source does not name one. */
  ownerAdmin?: string;
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export class HelpRequested extends Error {}

const USAGE = `usage: bun scripts/import.ts --from <base-url> --token <token> --repository <owner/name> \\
         [--owner <korrekt-owner>] [--users <map.json>] [--git-user <login>] [--dry-run] \\
         [--create-owner] [--owner-admin <login>]

  --from        Forgejo/Gitea web URL (the client appends /api/v1), an API URL ending
                in /api/v1 or /api/v3, or https://api.github.com
  --token       A token with repository read access. Falls back to KORREKT_IMPORT_TOKEN.
  --repository  owner/name on the source.
  --owner       Korrekt owner to import into; the source owner when omitted.
  --users       JSON object mapping source logins to Korrekt logins.
  --git-user    Username for the Git fetch's basic auth. Defaults to x-access-token,
                which GitHub accepts; a Forgejo token may need its owner's login.
  --dry-run     Read the source and print what would happen. Writes nothing.
  --create-owner  Create the owning group from the source organisation (members and
                admins, mapped logins only). Without it an unknown owner is refused.
  --owner-admin   A Korrekt login to administer that group. Needed when the source does
                not name its owners (Forgejo lists members, not owners).

The import is one-way, admin-run and resumable: a second run skips what the ledger has
already recorded. See docs/admin/import.md.`;

function nextValue(argv: string[], index: number, flag: string): [string, number] {
  const next = argv[index + 1];
  if (next === undefined || next.startsWith("--")) {
    throw new UsageError(`${flag} needs a value`);
  }
  return [next, index + 2];
}

export function parseImportArgs(argv: string[]): ImportArgs {
  const parsed: Partial<ImportArgs> = { dryRun: false };
  let index = 0;
  while (index < argv.length) {
    const arg = argv[index] ?? "";
    if (arg === "--help" || arg === "-h") throw new HelpRequested(USAGE);
    if (arg === "--dry-run") {
      parsed.dryRun = true;
      index += 1;
      continue;
    }
    if (arg === "--create-owner") {
      parsed.createOwner = true;
      index += 1;
      continue;
    }

    const separator = arg.indexOf("=");
    const flag = separator > 0 ? arg.slice(0, separator) : arg;
    const inline = separator > 0 ? arg.slice(separator + 1) : undefined;
    const take = (): string => {
      if (inline !== undefined && inline !== "") return inline;
      const [taken, next] = nextValue(argv, index, flag);
      index = next - 1;
      return taken;
    };

    switch (flag) {
      case "--from":
        parsed.from = take();
        break;
      case "--token":
        parsed.token = take();
        break;
      case "--repository":
        parsed.repository = take();
        break;
      case "--owner":
        parsed.owner = take();
        break;
      case "--users":
        parsed.users = take();
        break;
      case "--git-user":
        parsed.gitUser = take();
        break;
      case "--owner-admin":
        parsed.ownerAdmin = take();
        break;
      default:
        throw new UsageError(`unknown argument "${arg}"\n\n${USAGE}`);
    }
    index += 1;
  }

  if (!parsed.from) throw new UsageError(`--from is required\n\n${USAGE}`);
  if (!parsed.repository) throw new UsageError(`--repository is required\n\n${USAGE}`);
  return parsed as ImportArgs;
}
