import { FILE_EXTENSION_ICONS } from "./extensions";
import { FOLDER_ICONS } from "./folders";
import { FILE_NAME_ICONS } from "./names";

/**
 * A lookup on a plain object answers for what it inherits too, so a file named
 * `constructor` would match `Object.prototype.constructor` and the page would be handed a
 * function where an icon name belongs. Own properties only.
 */
function own<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

/** A name beats its extension, and an unknown extension is the generic document. */
export function fileIconKey(name: string): string {
  const lower = name.toLowerCase();
  const named = own(FILE_NAME_ICONS, lower);
  if (named) return named;
  const dot = lower.lastIndexOf(".");
  const extension = dot > 0 ? lower.slice(dot + 1) : "";
  return own(FILE_EXTENSION_ICONS, extension) ?? "document";
}

export function folderIconKey(name: string): string {
  return own(FOLDER_ICONS, name.toLowerCase()) ?? "folder-base";
}
