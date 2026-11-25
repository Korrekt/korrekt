import { publishReload } from "../web/reload";

/**
 * What to print as this process's build: a fingerprint of the code it is running.
 *
 * Computed from the files themselves rather than baked in at build time, because the two
 * ways this app runs disagree about where the code lives — an image carries a copy, a
 * development stack mounts the checkout — and a stamp taken from the image would then
 * describe a tree that is no longer the one being served. Hashing what is on disk is the
 * same value in both cases, and it is the value that answers "is this page stale?".
 */
async function buildStamp(): Promise<string> {
  const files: string[] = [];
  for (const pattern of ["src/**/*", "docs/**/*"]) {
    for await (const path of new Bun.Glob(pattern).scan({ cwd: process.cwd() })) {
      files.push(path);
    }
  }

  // The same construction as this shell one-liner, byte for byte, so the two numbers can
  // be compared instead of merely believed:
  //
  //     find src docs -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum
  //
  // Sorted, because a directory listing is not ordered and the point is that one tree
  // gives one number.
  const lines: string[] = [];
  for (const path of files.sort()) {
    const digest = new Bun.CryptoHasher("sha256")
      .update(await Bun.file(path).arrayBuffer())
      .digest("hex");
    lines.push(`${digest}  ${path}\n`);
  }
  return new Bun.CryptoHasher("sha256").update(lines.join("")).digest("hex").slice(0, 12);
}

// The stamp is refreshed on a timer rather than once: a value computed at boot described
// the tree the process started from, so editing a template left `/healthz` reporting code
// that was no longer running — the opposite of what the number is for.
//
// In development the same loop is the hot reload (0066): a change is published to every open
// tab, which compares the stamp with the one it was rendered from and reloads itself. The
// interval is shorter there because the point is to see an edit while you are still looking
// at the page.
export async function startBuildStamp(options: { liveReload: boolean }): Promise<{
  build: () => string;
}> {
  let build = await buildStamp();
  const refreshBuild = () => {
    buildStamp()
      .then((next) => {
        if (next === build) return;
        build = next;
        if (options.liveReload) publishReload(next);
      })
      .catch(() => {
        // A filesystem that cannot be read leaves the last good value in place.
      });
  };
  setInterval(refreshBuild, options.liveReload ? 1_000 : 5_000).unref?.();
  return { build: () => build };
}
