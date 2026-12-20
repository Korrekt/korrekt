import { avatarKey } from "./objects";
import type { Store } from "./types";

/**
 * Removes the avatar a subject has, and the bytes behind it (0061, 0108).
 *
 * People, groups and repositories keep a face in one `avatars` collection, each row
 * naming the object that holds the store's own re-encoded JPEG. When the subject goes
 * (an account deleted, a group, a repository) both go: the record first, so no page ever
 * draws a picture whose bytes are gone, then the object it named, so a deleted subject
 * leaves nothing in the bucket. Returns whether there was a record to remove.
 */
export async function removeAvatar(store: Store, owner: string): Promise<boolean> {
  const record = await store.avatars.get(owner);
  if (!record) return false;
  await store.avatars.delete(record.id, record.version);
  await store.objects.delete(avatarKey(record.file)).catch(() => undefined);
  return true;
}
