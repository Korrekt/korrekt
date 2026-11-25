/**
 * The one piece of script in the product. Without it the toggle is a form that reloads
 * the page in the other theme; with it the switch is instant and the button keeps
 * pointing the right way when the operating system is deciding.
 */
export const THEME_SCRIPT = `
(function () {
  var root = document.documentElement;
  var form = document.querySelector(".theme-toggle");
  if (!form) return;
  var button = form.querySelector("button");
  var field = form.querySelector('input[name="theme"]');
  var label = form.querySelector(".theme-label");
  var current = function () {
    if (root.dataset.theme) return root.dataset.theme;
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dusk" : "light";
  };
  // The framework reads the theme from the attribute, so "follow the system" has to
  // resolve here; the server sends no attribute for it.
  if (!root.dataset.theme) {
    root.dataset.theme = window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dusk"
      : "light";
  }
  var describe = function (theme) {
    if (label) label.textContent = "Switch to " + (theme === "dusk" ? "light" : "dusk") + " theme";
    if (field) field.value = theme === "dusk" ? "light" : "dusk";
  };
  describe(current());
  button.addEventListener("click", function (event) {
    // The cookie is the same one /settings/theme writes, so a reload keeps the choice.
    event.preventDefault();
    var next = current() === "dusk" ? "light" : "dusk";
    root.dataset.theme = next;
    document.cookie = "korrekt_theme=" + next + "; path=/; max-age=31536000; samesite=lax";
    describe(next);
  });
})();
`;

/**
 * The command palette. One overlay, one keystroke, every page. It is deliberately a
 * static list of places, actions and — on a console — the page's own records, all
 * rendered by the server: the filtering is local, so it opens instantly and works on a
 * page whose data never left the server. A menu that has to fetch before it can show
 * anything is a menu nobody uses.
 */
export const PALETTE_SCRIPT = `
(function () {
  var dialog = document.getElementById("command-palette");
  if (!dialog || typeof dialog.showModal !== "function") return;
  var field = dialog.querySelector("input");
  // A console page draws its own rows into a hidden group. Moving it into the panel
  // before the items are collected gives the palette a group of records without a
  // second filter or a read: the script only ever sees links the page already held.
  var source = document.querySelector("[data-palette-records]");
  var panel = dialog.querySelector(".palette__panel");
  if (source && panel) {
    var group = source.querySelector(".palette__group");
    var anchor = panel.querySelector(".palette__group");
    if (group && group.querySelector("[data-palette-item]")) {
      // The mock puts the records between the places and the commands.
      if (anchor) anchor.parentNode.insertBefore(group, anchor.nextSibling);
      else panel.insertBefore(group, dialog.querySelector(".palette__foot"));
    }
    source.remove();
  }
  var items = Array.prototype.slice.call(dialog.querySelectorAll("[data-palette-item]"));
  var selected = 0;

  function visible() {
    return items.filter(function (item) { return !item.hidden; });
  }
  function draw() {
    var shown = visible();
    items.forEach(function (item) { item.removeAttribute("aria-selected"); });
    if (shown[selected]) {
      shown[selected].setAttribute("aria-selected", "true");
      shown[selected].scrollIntoView({ block: "nearest" });
    }
  }
  function filter() {
    var term = field.value.trim().toLowerCase();
    items.forEach(function (item) {
      var text = (item.getAttribute("data-label") || item.textContent || "").toLowerCase();
      item.hidden = term !== "" && text.indexOf(term) === -1;
    });
    // A heading with nothing under it is noise, so an emptied group goes too. The
    // records group never exists on a page with no rows, so this is its other edge.
    dialog.querySelectorAll(".palette__group").forEach(function (group) {
      group.hidden = !group.querySelector("[data-palette-item]:not([hidden])");
    });
    selected = 0;
    draw();
  }
  function open() {
    if (dialog.open) return;
    field.value = "";
    filter();
    dialog.showModal();
    field.focus();
  }
  function close() { if (dialog.open) dialog.close(); }

  document.querySelectorAll(".palette-open").forEach(function (button) {
    button.addEventListener("click", function (event) { event.preventDefault(); open(); });
  });
  field.addEventListener("input", filter);
  field.addEventListener("keydown", function (event) {
    var shown = visible();
    if (event.key === "ArrowDown") {
      event.preventDefault();
      selected = Math.min(selected + 1, shown.length - 1);
      draw();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      selected = Math.max(selected - 1, 0);
      draw();
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (shown[selected]) window.location.href = shown[selected].getAttribute("href");
    }
  });
  document.addEventListener("keydown", function (event) {
    var target = event.target;
    var typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
    if (event.defaultPrevented) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" && !typing) {
      event.preventDefault();
      open();
    } else if (event.key === "/" && !typing && !dialog.open) {
      event.preventDefault();
      open();
    }
  });
  dialog.addEventListener("click", function (event) {
    if (event.target === dialog) close();
  });
  dialog.addEventListener("close", function () { field.value = ""; });
  dialog.querySelectorAll("[data-palette-close]").forEach(function (button) {
    button.addEventListener("click", close);
  });
})();
`;

/**
 * The header's menus are `<details>`, so they open and close with no script. This adds
 * only what a floating panel owes the reader: a click anywhere else closes it, and Escape
 * closes it and returns focus to the trigger. The shape is the palette's: one listener on
 * the document, not one per menu.
 */
export const MENU_SCRIPT = `
(function () {
  var menus = Array.prototype.slice.call(document.querySelectorAll("details.menu"));
  if (!menus.length) return;

  function close(menu, restore) {
    if (!menu.open) return;
    menu.open = false;
    if (!restore) return;
    var trigger = menu.querySelector("summary");
    if (trigger) trigger.focus();
  }

  document.addEventListener("click", function (event) {
    menus.forEach(function (menu) {
      if (menu.open && !menu.contains(event.target)) close(menu, false);
    });
  });
  document.addEventListener("keydown", function (event) {
    if (event.key !== "Escape") return;
    menus.forEach(function (menu) {
      if (menu.open) close(menu, true);
    });
  });
})();
`;
