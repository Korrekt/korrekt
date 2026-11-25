import { FILE_ICONS, type FileIconData } from "../file-icons";

/**
 * File and folder type icons (Material Icon Theme, MIT — see `file-icons.ts`).
 *
 * These are the one place the product uses a second icon set. A language or a file type
 * has its own mark and its own colour in every editor people use, and a single-stroke
 * outline cannot carry that: `ts`, `rs` and `md` look identical at 16px when they all
 * share one glyph. The UI's own actions stay Lucide (one stroke grid, one weight); the
 * thing a file *is* comes from here.
 */
export { FileIcon, FolderIcon } from "./glyph";
export { fileIconKey, folderIconKey } from "./keys";
export { FILE_EXTENSION_ICONS } from "./extensions";
export { FOLDER_ICONS } from "./folders";
export { FILE_NAME_ICONS } from "./names";
