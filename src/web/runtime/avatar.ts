import type { Stage5 } from "./chain";
import { AvatarImageError, fetchProviderAvatar, normaliseAvatar } from "../../lib/avatar-image";
import { log } from "../../lib/logger";
import { avatarKey } from "../../store/objects";
import type { WebContext } from "./types";

export function avatarRuntime(rt: Stage5) {
  const { deps, avatarVersionsByRequest } = rt;

  /**
   * Every avatar version this request needs, from one read of the collection (0061).
   *
   * The same collection holds a person's face, a group's and a repository's icon under
   * `owner/name` (0108). The shell and the page it frames ask about different subjects on
   * the same request, so the answer is remembered against the request rather than scanned
   * again — a list of a hundred repositories must not be a hundred reads.
   */
  async function avatarsFor(c: WebContext): Promise<Map<string, string>> {
    const cached = avatarVersionsByRequest.get(c.req.raw);
    if (cached) return cached;
    const versions = new Map<string, string>();
    try {
      for (const record of await deps.deps.store.avatars.list()) {
        versions.set(record.id, record.hash);
      }
    } catch {
      // A page with generated faces is better than a page that will not render.
    }
    avatarVersionsByRequest.set(c.req.raw, versions);
    return versions;
  }

  /**
   * Stores an uploaded avatar under any key — a login, a group's key, or a repository's
   * `owner/name` (0108). The type is decided by the bytes, not the filename or the declared
   * type: a browser that says "image/png" for something else is the ordinary case, and an
   * SVG served from this origin would be a script-execution surface, so SVG is refused
   * rather than sanitised.
   */
  async function storeAvatar(
    owner: string,
    upload: unknown,
  ): Promise<{ ok: true; contentType: string; bytes: number } | { ok: false; message: string }> {
    if (!(upload instanceof File)) return { ok: false, message: "Choose an image to upload." };
    if (upload.size > 1024 * 1024)
      return { ok: false, message: "An avatar must be 1 MiB or smaller." };

    const original = new Uint8Array(await upload.arrayBuffer());

    // 0061: what is stored is an image this process produced — decoded, squared and
    // re-encoded to an opaque JPEG. Storing the upload would store whatever the uploader
    // chose (EXIF, animation, a polyglot that is also HTML) and serve it from our origin.
    let bytes: Uint8Array;
    try {
      bytes = await normaliseAvatar(original);
    } catch (error) {
      return {
        ok: false,
        message:
          error instanceof AvatarImageError ? error.message : "That image could not be processed.",
      };
    }

    const contentType = "image/jpeg";
    const hash = new Bun.CryptoHasher("sha256").update(bytes).digest("hex").slice(0, 16);
    const file = `${owner.replace(/[^a-z0-9._-]/gi, "_")}-${hash}.jpg`;
    await deps.deps.store.objects.put(avatarKey(file), bytes, contentType);

    const existing = await deps.deps.store.avatars.get(owner);
    await deps.deps.store.avatars.put(
      {
        id: owner,
        version: (existing?.version ?? 0) + 1,
        login: owner,
        file,
        contentType,
        hash,
        updatedAt: deps.now(),
      },
      existing?.version ?? 0,
    );
    return { ok: true, contentType, bytes: bytes.length };
  }

  /**
   * "Only if none is set." A person who uploaded a picture or deleted one has made a
   * decision; a provider that keeps sending its own must not undo it.
   */
  async function refillAvatarFromProvider(login: string, picture?: string): Promise<void> {
    if (!login || !picture) return;
    const store = deps.deps?.store;
    if (!store) return;
    try {
      if (await store.avatars.has(login)) return;
      const bytes = await fetchProviderAvatar(picture, {
        allowPrivate: deps.deps.allowPrivateAvatars === true,
      });
      const hash = new Bun.CryptoHasher("sha256").update(bytes).digest("hex").slice(0, 16);
      const file = `${login.replace(/[^a-z0-9._-]/gi, "_")}-${hash}.jpg`;
      await store.objects.put(avatarKey(file), bytes, "image/jpeg");
      await store.avatars.put(
        {
          id: login,
          version: 1,
          login,
          file,
          contentType: "image/jpeg",
          hash,
          updatedAt: deps.now(),
        },
        0,
      );
    } catch (error) {
      // A provider picture is a convenience. A sign-in must not fail because it was
      // unreachable, unreadable, or pointed somewhere the guard refuses.
      log.warn("provider avatar skipped", {
        login,
        ...(error instanceof Error ? { error: error.message } : {}),
      });
    }
  }

  return { storeAvatar, refillAvatarFromProvider, avatarsFor };
}

export type AvatarRuntime = ReturnType<typeof avatarRuntime>;
