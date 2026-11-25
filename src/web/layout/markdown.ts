/**
 * Markdown writing, GitHub-shaped: a formatting bar, Write/Preview tabs, and an
 * ordinary textarea that still submits Markdown. The preview is rendered by the
 * same server function that renders comments, so the two cannot disagree.
 */
export const MARKDOWN_SCRIPT = `
(function () {
  var editors = document.querySelectorAll("[data-markdown-editor]");
  if (!editors.length) return;
  var sequence = new WeakMap();

  function changed(textarea) {
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function wrap(textarea, before, after, placeholder) {
    var start = textarea.selectionStart;
    var end = textarea.selectionEnd;
    var selected = textarea.value.slice(start, end) || placeholder;
    textarea.value = textarea.value.slice(0, start) + before + selected + after + textarea.value.slice(end);
    textarea.focus();
    textarea.selectionStart = start + before.length;
    textarea.selectionEnd = start + before.length + selected.length;
    changed(textarea);
  }

  function prefixLines(textarea, prefix) {
    var value = textarea.value;
    var start = textarea.selectionStart;
    var end = textarea.selectionEnd;
    var newline = String.fromCharCode(10);
    var lineStart = value.lastIndexOf(newline, start - 1) + 1;
    var lineEnd = value.indexOf(newline, end);
    if (lineEnd === -1) lineEnd = value.length;
    var block = value.slice(lineStart, lineEnd);
    var next = block.split(newline).map(function (line, index) {
      return (typeof prefix === "function" ? prefix(index) : prefix) + line;
    }).join(newline);
    textarea.value = value.slice(0, lineStart) + next + value.slice(lineEnd);
    textarea.focus();
    textarea.selectionStart = lineStart;
    textarea.selectionEnd = lineStart + next.length;
    changed(textarea);
  }

  function format(textarea, action) {
    if (action === "bold") wrap(textarea, "**", "**", "bold text");
    else if (action === "italic") wrap(textarea, "_", "_", "italic text");
    else if (action === "heading") prefixLines(textarea, "## ");
    else if (action === "quote") prefixLines(textarea, "> ");
    else if (action === "list") prefixLines(textarea, "- ");
    else if (action === "list-ordered") prefixLines(textarea, function (index) { return index + 1 + ". "; });
    else if (action === "link") wrap(textarea, "[", "](https://)", "link text");
    else if (action === "code") {
      var start = textarea.selectionStart;
      var end = textarea.selectionEnd;
      var selected = textarea.value.slice(start, end);
      var newline = String.fromCharCode(10);
      var tick = String.fromCharCode(96);
      if (selected.indexOf(newline) !== -1) {
        wrap(textarea, tick + tick + tick + newline, newline + tick + tick + tick, "code");
      } else {
        wrap(textarea, tick, tick, "code");
      }
    }
  }

  Array.prototype.forEach.call(editors, function (editor) {
    var textarea = editor.querySelector("textarea");
    var previewPane = editor.querySelector('[data-md-pane="preview"]');
    if (!textarea || !previewPane) return;
    var modes = editor.querySelectorAll("[data-md-mode]");
    var tools = editor.querySelectorAll("[data-md-action]");
    var timer = 0;

    function renderPreview() {
      var ticket = (sequence.get(editor) || 0) + 1;
      sequence.set(editor, ticket);
      previewPane.innerHTML = '<p class="muted">Rendering...</p>';
      fetch("/markdown/preview", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: textarea.value }),
      })
        .then(function (response) {
          if (!response.ok) throw new Error("preview");
          return response.text();
        })
        .then(function (html) {
          if (sequence.get(editor) !== ticket) return;
          previewPane.innerHTML = html || '<p class="muted">Nothing to preview.</p>';
        })
        .catch(function () {
          if (sequence.get(editor) !== ticket) return;
          previewPane.textContent = "The preview could not be rendered.";
        });
    }

    function setMode(next) {
      Array.prototype.forEach.call(modes, function (button) {
        button.setAttribute(
          "aria-selected",
          button.getAttribute("data-md-mode") === next ? "true" : "false",
        );
      });
      Array.prototype.forEach.call(editor.querySelectorAll("[data-md-pane]"), function (pane) {
        pane.hidden = pane.getAttribute("data-md-pane") !== next;
      });
      if (next === "preview") renderPreview();
      else textarea.focus();
    }

    Array.prototype.forEach.call(modes, function (button) {
      button.addEventListener("click", function () {
        setMode(button.getAttribute("data-md-mode") || "write");
      });
    });

    Array.prototype.forEach.call(tools, function (button) {
      button.addEventListener("mousedown", function (event) { event.preventDefault(); });
      button.addEventListener("click", function () {
        setMode("write");
        format(textarea, button.getAttribute("data-md-action") || "");
      });
    });

    textarea.addEventListener("keydown", function (event) {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      var key = event.key.toLowerCase();
      if (key === "b") { event.preventDefault(); format(textarea, "bold"); }
      else if (key === "i") { event.preventDefault(); format(textarea, "italic"); }
      else if (key === "k") { event.preventDefault(); format(textarea, "link"); }
    });

    textarea.addEventListener("invalid", function () {
      // An empty required body in Preview would otherwise make the browser try to
      // focus a hidden control.
      setMode("write");
      textarea.focus();
    });

    textarea.addEventListener("input", function () {
      if (previewPane.hidden) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(renderPreview, 180);
    });
  });
})();
`;
