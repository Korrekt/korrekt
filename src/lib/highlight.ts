export type CodeLanguage =
  | "ts"
  | "js"
  | "rust"
  | "json"
  | "css"
  | "html"
  | "yaml"
  | "shell"
  | "python"
  | "go"
  | "markdown"
  | "plain";

const KEYWORDS: Partial<Record<CodeLanguage, Set<string>>> = {
  ts: new Set(
    "abstract as async await break case catch class const continue debugger default delete do else enum export extends false finally for from function get if implements import in instanceof interface keyof let new null of private protected public readonly return satisfies set static super switch this throw true try type typeof undefined var void while with yield".split(
      " ",
    ),
  ),
  js: new Set(
    "async await break case catch class const continue debugger default delete do else export extends false finally for from function get if import in instanceof let new null of return set static super switch this throw true try typeof undefined var void while with yield".split(
      " ",
    ),
  ),
  rust: new Set(
    "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while".split(
      " ",
    ),
  ),
  go: new Set(
    "break case chan const continue default defer else fallthrough false for func go goto if import interface map nil package range return select struct switch true type var".split(
      " ",
    ),
  ),
  python: new Set(
    "and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield".split(
      " ",
    ),
  ),
  shell: new Set(
    "case do done elif else esac export fi for function if in local return then until while".split(
      " ",
    ),
  ),
  json: new Set(["true", "false", "null"]),
  yaml: new Set(["true", "false", "null", "yes", "no", "on", "off"]),
};

const LITERALS = new Set(["true", "false", "null", "undefined", "nil", "None", "True", "False"]);

const LINE_COMMENT: Partial<Record<CodeLanguage, string>> = {
  ts: "//",
  js: "//",
  rust: "//",
  go: "//",
  yaml: "#",
  shell: "#",
  python: "#",
};

const BLOCK_COMMENT = new Set<CodeLanguage>(["ts", "js", "rust", "go", "css", "html"]);

const KEY_BEFORE_COLON = new Set<CodeLanguage>([
  "ts",
  "js",
  "rust",
  "json",
  "css",
  "yaml",
  "python",
  "go",
]);

export function languageFromTag(tag: string | undefined): CodeLanguage {
  const name = (tag ?? "").toLowerCase();
  if (["ts", "tsx", "typescript"].includes(name)) return "ts";
  if (["js", "jsx", "javascript", "mjs", "cjs"].includes(name)) return "js";
  if (["rs", "rust"].includes(name)) return "rust";
  if (["json", "jsonc"].includes(name)) return "json";
  if (["css", "scss", "sass"].includes(name)) return "css";
  if (["html", "htm"].includes(name)) return "html";
  if (["yaml", "yml"].includes(name)) return "yaml";
  if (["sh", "bash", "shell", "zsh"].includes(name)) return "shell";
  if (["py", "python"].includes(name)) return "python";
  if (["go", "golang"].includes(name)) return "go";
  if (["md", "mdx", "markdown"].includes(name)) return "markdown";
  return "plain";
}

export function languageFor(path: string): CodeLanguage {
  const lower = path.toLowerCase();
  if (/\.(ts|tsx|mts|cts)$/.test(lower)) return "ts";
  if (/\.(js|jsx|mjs|cjs)$/.test(lower)) return "js";
  if (/\.rs$/.test(lower)) return "rust";
  if (/\.(json|jsonc)$/.test(lower)) return "json";
  if (/\.(css|scss|sass)$/.test(lower)) return "css";
  if (/\.(html|htm)$/.test(lower)) return "html";
  if (/\.(yml|yaml)$/.test(lower)) return "yaml";
  if (/\.(sh|bash|zsh)$/.test(lower)) return "shell";
  if (/\.py$/.test(lower)) return "python";
  if (/\.go$/.test(lower)) return "go";
  if (/\.(md|mdx|markdown)$/.test(lower)) return "markdown";
  return "plain";
}

/** One HTML string per source line; every token is escaped before it is wrapped. */
export function highlightLines(source: string, language: CodeLanguage): string[] {
  if (language === "plain" || language === "markdown") {
    return source.split("\n").map(escapeHtml);
  }
  const state = { blockComment: false };
  return source.split("\n").map((line) => highlightLine(line, language, state));
}

function highlightLine(
  line: string,
  language: CodeLanguage,
  state: { blockComment: boolean },
): string {
  const keywords = KEYWORDS[language] ?? new Set<string>();
  const lineComment = LINE_COMMENT[language];
  let output = "";
  let index = 0;

  while (index < line.length) {
    if (state.blockComment) {
      const end = line.indexOf("*/", index);
      if (end === -1) {
        output += token("comment", line.slice(index));
        break;
      }
      output += token("comment", line.slice(index, end + 2));
      state.blockComment = false;
      index = end + 2;
      continue;
    }

    if (lineComment && line.startsWith(lineComment, index)) {
      output += token("comment", line.slice(index));
      break;
    }

    if (BLOCK_COMMENT.has(language) && line.startsWith("/*", index)) {
      const end = line.indexOf("*/", index + 2);
      if (end === -1) {
        output += token("comment", line.slice(index));
        state.blockComment = true;
        break;
      }
      output += token("comment", line.slice(index, end + 2));
      index = end + 2;
      continue;
    }

    const char = line[index]!;
    if (char === '"' || char === "'" || char === "`") {
      let end = index + 1;
      while (end < line.length) {
        if (line[end] === "\\") {
          end += 2;
          continue;
        }
        if (line[end] === char) {
          end += 1;
          break;
        }
        end += 1;
      }
      const rest = line.slice(end).trimStart();
      const kind = language === "json" && rest.startsWith(":") ? "key" : "string";
      output += token(kind, line.slice(index, end));
      index = end;
      continue;
    }

    const previous = index > 0 ? line[index - 1]! : "";
    if (/[0-9]/.test(char) && !/[A-Za-z0-9_$./:-]/.test(previous)) {
      let end = index + 1;
      while (end < line.length && /[0-9a-fA-FxX._]/.test(line[end]!)) end += 1;
      output += token("number", line.slice(index, end));
      index = end;
      continue;
    }

    if (/[A-Za-z_$]/.test(char)) {
      let end = index + 1;
      while (end < line.length && /[A-Za-z0-9_$]/.test(line[end]!)) end += 1;
      const word = line.slice(index, end);
      const rest = line.slice(end).trimStart();
      const kind = LITERALS.has(word)
        ? "literal"
        : keywords.has(word)
          ? "keyword"
          : KEY_BEFORE_COLON.has(language) && rest.startsWith(":")
            ? "key"
            : rest.startsWith("(")
              ? "function"
              : "";
      output += kind ? token(kind, word) : escapeHtml(word);
      index = end;
      continue;
    }

    output += escapeHtml(char);
    index += 1;
  }

  return output;
}

function token(kind: string, value: string): string {
  return `<span class="tok-${kind}">${escapeHtml(value)}</span>`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
