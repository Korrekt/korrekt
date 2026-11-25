import { FILE_EXTENSION_ICONS } from "./extensions";
import { FOLDER_ICONS } from "./folders";
import { FILE_NAME_ICONS } from "./names";

/** A name beats its extension, and an unknown extension is the generic document. */

export function fileIconKey(name: string): string {
  const lower = name.toLowerCase();
  const named = FILE_NAME_ICONS[lower];
  if (named) return named;
  const dot = lower.lastIndexOf(".");
  const extension = dot > 0 ? lower.slice(dot + 1) : "";
  return FILE_EXTENSION_ICONS[extension] ?? "document";
}

export function folderIconKey(name: string): string {
  return FOLDER_ICONS[name.toLowerCase()] ?? "folder-base";
}
