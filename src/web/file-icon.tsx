import { Icon, type IconName } from "./icons";

const TYPES: Array<{
  extensions: string[];
  icon: IconName;
  tone: string;
}> = [
  { extensions: ["ts", "tsx", "mts", "cts"], icon: "file-code", tone: "ts" },
  { extensions: ["js", "jsx", "mjs", "cjs"], icon: "file-code", tone: "js" },
  { extensions: ["rs"], icon: "file-code", tone: "rust" },
  { extensions: ["json", "jsonc"], icon: "file", tone: "json" },
  { extensions: ["md", "mdx", "markdown"], icon: "file-text", tone: "markdown" },
  { extensions: ["yml", "yaml"], icon: "file", tone: "yaml" },
  { extensions: ["toml"], icon: "file", tone: "toml" },
  { extensions: ["css", "scss", "sass"], icon: "file-code", tone: "css" },
  { extensions: ["html", "htm"], icon: "file-code", tone: "html" },
  { extensions: ["sh", "bash", "zsh"], icon: "file-code", tone: "shell" },
  { extensions: ["py"], icon: "file-code", tone: "python" },
  { extensions: ["go"], icon: "file-code", tone: "go" },
  { extensions: ["proto"], icon: "file-code", tone: "proto" },
  { extensions: ["sql"], icon: "file", tone: "sql" },
  { extensions: ["png", "jpg", "jpeg", "gif", "webp", "ico", "svg"], icon: "file", tone: "image" },
  { extensions: ["lock"], icon: "file", tone: "lock" },
];

const NAMES: Record<string, { icon: IconName; tone: string }> = {
  dockerfile: { icon: "file-code", tone: "docker" },
  makefile: { icon: "file-code", tone: "make" },
  ".gitignore": { icon: "file", tone: "config" },
  ".env": { icon: "file", tone: "config" },
};

/** The repo tree's file glyph: the extension changes the shape where it can, and the
 * colour so a column of paths is scannable without reading every suffix. */
export function FileIcon(props: { name: string; size?: number }) {
  const lower = props.name.toLowerCase();
  const named = NAMES[lower];
  const extension = lower.includes(".") ? lower.split(".").pop() ?? "" : "";
  const type =
    named ??
    TYPES.find((entry) => entry.extensions.includes(extension)) ?? {
      icon: "file" as IconName,
      tone: "default",
    };
  return <Icon name={type.icon} size={props.size ?? 19} class={`file-glyph file-tone--${type.tone}`} />;
}
