import { Icon, type IconName } from "./icons";

const TOOLS: Array<{ action: string; icon: IconName; label: string; key: string }> = [
  { action: "bold", icon: "bold", label: "Bold", key: "B" },
  { action: "italic", icon: "italic", label: "Italic", key: "I" },
  { action: "heading", icon: "heading", label: "Heading", key: "H" },
  { action: "quote", icon: "quote", label: "Quote", key: "Q" },
  { action: "link", icon: "link", label: "Link", key: "K" },
  { action: "code", icon: "code", label: "Code", key: "E" },
  { action: "list", icon: "list", label: "Bulleted list", key: "U" },
  { action: "list-ordered", icon: "list-ordered", label: "Numbered list", key: "O" },
];

/**
 * GitHub-shaped Markdown editing: a formatting bar, Write/Preview tabs, and a
 * textarea that still submits plain Markdown with the form.
 */
export function MarkdownEditor(props: {
  id: string;
  name: string;
  /** The accessible name. Omit it when a visible label outside the editor names it. */
  label?: string;
  value?: string;
  placeholder?: string;
  required?: boolean;
  rows?: number;
  hint?: string;
}) {
  const writeId = `${props.id}-write`;
  const previewId = `${props.id}-preview`;
  return (
    <div class="md-editor" data-markdown-editor>
      <div class="md-editor__bar">
        <div class="md-editor__tools" role="toolbar" aria-label="Markdown formatting">
          {TOOLS.map((tool) => (
            <button
              type="button"
              class="md-editor__tool"
              data-md-action={tool.action}
              aria-label={tool.label}
              title={`${tool.label} (Ctrl+${tool.key})`}
            >
              <Icon name={tool.icon} size={16} />
            </button>
          ))}
        </div>
        <div class="md-editor__modes" role="tablist" aria-label="Write or preview">
          <button
            type="button"
            class="md-editor__mode"
            id={`${writeId}-tab`}
            data-md-mode="write"
            role="tab"
            aria-controls={writeId}
            aria-selected="true"
          >
            Write
          </button>
          <button
            type="button"
            class="md-editor__mode"
            id={`${previewId}-tab`}
            data-md-mode="preview"
            role="tab"
            aria-controls={previewId}
            aria-selected="false"
          >
            Preview
          </button>
        </div>
      </div>

      <div id={writeId} data-md-pane="write" role="tabpanel" aria-labelledby={`${writeId}-tab`}>
        {props.label ? (
          <label class="visually-hidden" for={props.id}>
            {props.label}
          </label>
        ) : null}
        <textarea
          class="md-editor__input"
          id={props.id}
          name={props.name}
          rows={props.rows ?? 8}
          required={props.required}
          placeholder={props.placeholder}
          spellcheck
        >
          {props.value}
        </textarea>
      </div>

      <div
        id={previewId}
        class="md-editor__preview markdown-body"
        data-md-pane="preview"
        role="tabpanel"
        aria-labelledby={`${previewId}-tab`}
        hidden
      />

      <div class="md-editor__hint">{props.hint ?? "Markdown supported."}</div>
    </div>
  );
}
