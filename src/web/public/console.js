/* Progressive enhancement for the console, plain script, no build step.
   Three jobs, each useless without the markup it finds:

   - the upload zone: a label for the native file input, so the picker and the form
     work with this file absent. With it, a drop is accepted and the selection is
     listed, because `input.files` is still what the form submits.
   - the editor's default commit message: a rename is a rename in words too.
   - find in file: a filter over the lines already on screen.

   Nothing here posts anything. A `<form>` submits `input.files`, and a fetch would
   carry a copy instead of the input. */

(function () {
  "use strict";

  var requests = document.querySelectorAll("[data-upload]");
  Array.prototype.forEach.call(requests, function (root) {
    var input = root.querySelector("[data-upload-input]");
    var zone = root.querySelector("[data-upload-zone]");
    var status = root.querySelector("[data-upload-status]");
    var list = root.querySelector("[data-upload-list]");
    var alert = root.querySelector("[data-upload-alert]");
    var alertText = root.querySelector("[data-upload-alert-text]");
    var form = root.closest("form");
    var submit = form ? form.querySelector("[data-upload-submit]") : null;
    if (!input || !zone) return;

    var limit = Number(root.getAttribute("data-upload-limit")) || 0;
    var selection = [];
    var depth = 0;
    var rebuildable = (function () {
      try {
        new DataTransfer();
        return true;
      } catch (error) {
        return false;
      }
    })();

    function size(bytes) {
      if (bytes < 1024) return bytes + " B";
      var value = bytes / 1024;
      var units = ["KiB", "MiB", "GiB"];
      var unit = 0;
      while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit += 1;
      }
      return (value >= 10 ? Math.round(value) : Math.round(value * 10) / 10) + " " + units[unit];
    }

    function draw() {
      var total = 0;
      Array.prototype.forEach.call(selection, function (file) {
        total += file.size;
      });
      var over = limit > 0 && total > limit;

      if (status) {
        status.textContent = selection.length
          ? selection.length +
            (selection.length === 1 ? " file chosen, " : " files chosen, ") +
            size(total) +
            "."
          : "No files chosen.";
      }

      zone.classList.toggle("upload__zone--too-big", over);
      if (alert) alert.hidden = !over;
      if (over && alertText) {
        alertText.textContent =
          "The selection is " +
          size(total) +
          ", over the " +
          size(limit) +
          " commit limit. Remove files until it fits.";
      }
      if (submit) submit.disabled = over;

      if (!list) return;
      list.innerHTML = "";
      list.hidden = selection.length === 0;
      Array.prototype.forEach.call(selection, function (file, index) {
        var item = document.createElement("li");
        item.className = "upload__item";

        var name = document.createElement("span");
        name.className = "upload__name";
        name.textContent = file.name;

        var measurement = document.createElement("span");
        measurement.className = "upload__size";
        measurement.textContent = size(file.size);

        item.appendChild(name);
        item.appendChild(measurement);

        if (rebuildable) {
          var remove = document.createElement("button");
          remove.type = "button";
          remove.className = "btn btn--sm btn--quiet upload__remove";
          remove.textContent = "Remove";
          remove.setAttribute("aria-label", "Remove " + file.name);
          remove.addEventListener("click", function () {
            choose(
              selection.filter(function (_file, at) {
                return at !== index;
              }),
            );
          });
          item.appendChild(remove);
        }

        list.appendChild(item);
      });
    }

    // A FileList cannot be edited in place: it is rebuilt, then assigned, so the form
    // still submits exactly the rows on screen. Without that, removing a row would be
    // a lie the upload would expose.
    function choose(next) {
      // Without a settable FileList a drop cannot reach the form; the label still opens
      // the picker, which is the honest fallback.
      if (!rebuildable) return;
      try {
        var transfer = new DataTransfer();
        Array.prototype.forEach.call(next, function (file) {
          transfer.items.add(file);
        });
        input.files = transfer.files;
        selection = Array.prototype.slice.call(input.files);
        draw();
      } catch (error) {
        // A browser that cannot rebuild the list keeps the native picker as its only
        // control; the rows stay, and so do the files the form will send.
      }
    }

    function adopt(files) {
      selection = Array.prototype.slice.call(files || []);
      draw();
    }

    input.addEventListener("change", function () {
      adopt(input.files);
    });

    zone.addEventListener("dragenter", function (event) {
      event.preventDefault();
      depth += 1;
      zone.classList.add("upload__zone--over");
    });
    zone.addEventListener("dragover", function (event) {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    });
    zone.addEventListener("dragleave", function () {
      depth -= 1;
      if (depth <= 0) {
        depth = 0;
        zone.classList.remove("upload__zone--over");
      }
    });
    zone.addEventListener("drop", function (event) {
      event.preventDefault();
      depth = 0;
      zone.classList.remove("upload__zone--over");
      if (event.dataTransfer && event.dataTransfer.files.length) {
        choose(event.dataTransfer.files);
      }
    });

    // A drop that misses the zone is still a drop on this page. The browser's default is
    // to navigate to the file, which would lose everything typed above it.
    root.addEventListener("dragover", function (event) {
      event.preventDefault();
    });
    root.addEventListener("drop", function (event) {
      event.preventDefault();
    });

    // The server draws no count (there is none to draw without script); once the script
    // is running, the empty state is a fact again.
    draw();
  });

  /* The editor draws "Update <path>" for the path that was opened. When the name field
     changes, the default says what is about to happen. A message someone typed is theirs;
     it is never replaced. */
  var editors = document.querySelectorAll("[data-rename-from]");
  Array.prototype.forEach.call(editors, function (form) {
    var from = form.getAttribute("data-rename-from");
    var path = form.querySelector('input[name="path"]');
    var message = form.querySelector('input[name="message"]');
    if (!from || !path || !message) return;

    var original = "Update " + from;
    // A restored form (or a server-drawn message) that is not the default was chosen by
    // somebody; treat it as typed rather than overwriting it on the first keystroke.
    var edited = message.value.trim() !== original;

    message.addEventListener("input", function () {
      edited = true;
    });

    path.addEventListener("input", function () {
      if (edited) return;
      var next = path.value.trim();
      message.value = next && next !== from ? "Rename " + from + " to " + next : original;
    });
  });

  /* Find in file. The code is every line in the document, so the field marks the rows
     that match and never hides the ones that do not: a line without its neighbours is
     not the file. Enter walks the matches; Escape puts the pane back. Without this
     script the field is inert and the code renders exactly as it did before. */
  var finds = document.querySelectorAll("[data-find-in-file]");
  Array.prototype.forEach.call(finds, function (root) {
    var field = root.querySelector("[data-find-input]");
    var count = root.querySelector("[data-find-count]");
    var pane = document.querySelector(".console-list.code");
    if (!field || !pane) return;
    // Without this script the field could not filter anything, so the server hides it
    // and only a pane that can answer reveals it.
    root.hidden = false;

    var lines = Array.prototype.slice.call(pane.querySelectorAll(".code__line"));
    var hits = [];
    var at = -1;

    function say() {
      if (!count) return;
      if (!hits.length) {
        count.textContent = field.value.trim() ? "No matches" : "";
        return;
      }
      count.textContent = at + 1 + " of " + hits.length;
    }

    function draw() {
      hits.forEach(function (line) {
        line.classList.remove("code__line--match", "code__line--match-current");
      });
      hits = [];
      at = -1;
      var term = field.value.trim().toLowerCase();
      if (term) {
        hits = lines.filter(function (line) {
          var code = line.querySelector("code");
          return code && code.textContent.toLowerCase().indexOf(term) !== -1;
        });
        hits.forEach(function (line) {
          line.classList.add("code__line--match");
        });
        if (hits.length) {
          at = 0;
          hits[0].classList.add("code__line--match-current");
        }
      }
      say();
    }

    function jump(step) {
      if (!hits.length) return;
      hits[at].classList.remove("code__line--match-current");
      at = (at + step + hits.length) % hits.length;
      hits[at].classList.add("code__line--match-current");
      hits[at].scrollIntoView({ block: "center" });
      say();
    }

    field.addEventListener("input", draw);
    field.addEventListener("keydown", function (event) {
      if (event.key === "Enter") {
        event.preventDefault();
        jump(event.shiftKey ? -1 : 1);
      } else if (event.key === "Escape") {
        event.preventDefault();
        field.value = "";
        draw();
      }
    });
  });
})();
