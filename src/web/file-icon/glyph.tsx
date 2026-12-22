import { FILE_ICONS, type FileIconData } from "../file-icons";
import { fileIconKey, folderIconKey } from "./keys";

/**
 * The theme's markup is injected through a wrapper rather than onto the `svg` element:
 * Hono's JSX gives every `<svg>` a namespace child, and an element may not have both
 * children and `dangerouslySetInnerHTML`. The wrapper is the page's, the drawing is not.
 */
function Glyph(props: { name: string; icon: FileIconData; size: number }) {
  const markup =
    `<svg width="${props.size}" height="${props.size}" viewBox="${props.icon.viewBox}" ` +
    `aria-hidden="true" focusable="false">${props.icon.body}</svg>`;
  // The name is kept on the wrapper, as the design mocks keep it: it says which mark a
  // row drew without making a reader infer it from a fill colour.
  //
  // The body is one static entry of the generated table in `src/web/file-icons`, picked
  // by a lookup on the file name and never request input, so nothing here is attacker
  // controlled; the only interpolated number is the icon size.
  return (
    <span
      class="file-glyph"
      data-file-icon={props.name}
      dangerouslySetInnerHTML={{ __html: markup }}
    />
  );
}

export function FileIcon(props: { name: string; size?: number }) {
  const key = fileIconKey(props.name);
  return (
    <Glyph name={key} icon={FILE_ICONS[key] ?? FILE_ICONS.document!} size={props.size ?? 18} />
  );
}

export function FolderIcon(props: { name?: string; size?: number }) {
  const key = folderIconKey(props.name ?? "");
  return (
    <Glyph
      name={key}
      icon={FILE_ICONS[key] ?? FILE_ICONS["folder-base"]!}
      size={props.size ?? 18}
    />
  );
}
