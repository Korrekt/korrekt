import type { Context, Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { avatarKey } from "../../store/objects";
import { generatedAvatar } from "../avatar";

export function registerAssets(web: Hono, rt: WebRuntime): void {
  const { deps, cssDir, frameworkFile, consoleScriptFile, assetVersion, readAsset } = rt;
  // The mark from the sign-in, at 32px. One file, no icon font, no sprite.
  web.get("/assets/favicon.svg", async () => {
    const svg = await Bun.file(new URL("../public/favicon.svg", import.meta.url)).text();
    return new Response(svg, {
      headers: {
        "content-type": "image/svg+xml",
        // Bundled at build time, so the bytes behind the URL change only with a deploy.
        "cache-control": "public, max-age=86400",
      },
    });
  });

  web.get("/assets/framework.css", async () => {
    const css = readAsset(frameworkFile);
    if (!css) return new Response("/* the design framework is missing */", { status: 404 });
    return new Response(css, {
      headers: {
        "content-type": "text/css; charset=utf-8",
        "cache-control": "public, max-age=31536000, immutable",
        etag: `"${assetVersion(frameworkFile)}"`,
      },
    });
  });

  web.get("/assets/app.css", async () => {
    const css = readAsset(cssDir);
    if (!css) return new Response("/* the stylesheet is missing */", { status: 404 });
    return new Response(css, {
      headers: {
        "content-type": "text/css; charset=utf-8",
        // The query carries the file's version, so this URL can be cached hard; the ETag
        // is here for the pathological case of a request without one.
        "cache-control": "public, max-age=31536000, immutable",
        etag: `"${assetVersion(cssDir)}"`,
      },
    });
  });

  // Plain script, one file: the console's progressive enhancement. Same rule as the
  // stylesheets — the query carries the hash, so an edited script is a new URL.
  web.get("/assets/console.js", async () => {
    const script = readAsset(consoleScriptFile);
    if (!script) return new Response("/* the script is missing */", { status: 404 });
    return new Response(script, {
      headers: {
        "content-type": "text/javascript; charset=utf-8",
        "cache-control": "public, max-age=31536000, immutable",
        etag: `"${assetVersion(consoleScriptFile)}"`,
      },
    });
  });

  /** One reader for every subject the collection holds: a login, a group, `owner/name`. */
  const serveAvatar = async (c: Context, key: string) => {
    const stored = await deps.deps.store.avatars.get(key);

    if (stored) {
      const object = await deps.deps.store.objects.get(avatarKey(stored.file));
      if (object) {
        return c.body(object.body, 200, {
          "content-type": stored.contentType,
          // With `?v=<hash>` the bytes behind a URL never change; without it they can, so
          // the browser has to ask again — otherwise removing an avatar leaves the old
          // face on screen for minutes.
          "cache-control": c.req.query("v") ? "public, max-age=31536000, immutable" : "no-cache",
        });
      }
    }

    // No uploaded face: a generated one, the same for a login every time (D50). Nothing
    // from the login is interpolated into the markup, so there is no string to escape.
    const svg = generatedAvatar(key);
    return c.body(svg, 200, {
      "content-type": "image/svg+xml",
      // Same reasoning: the generated tile replaces an uploaded one at the same URL.
      "cache-control": "no-cache",
    });
  };

  web.get("/avatars/:login", (c) => serveAvatar(c, c.req.param("login")));

  // A repository's icon is stored under `owner/name` (0108). The slash is a path
  // separator, not something to percent-encode: two segments, one key.
  web.get("/avatars/:owner/:repo", (c) =>
    serveAvatar(c, `${c.req.param("owner")}/${c.req.param("repo")}`),
  );
}
