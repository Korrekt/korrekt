/**
 * The board's script, and only that: a drag and a pair of arrow keys both end in the card's
 * own form submit, so nothing here posts. A click is the card's link — in a console that is
 * the selection, on `/board` the issue — and a drag that started before it came cancels it,
 * so one gesture cannot do both.
 */
export const BOARD_SCRIPT = `(function () {
  var board = document.querySelector("[data-board]");
  if (!board) return;
  var hint = document.querySelector("[data-board-hint]");
  var dragged = null;
  var moving = false;
  function say(message) { if (hint) hint.textContent = message; }
  function columns() {
    return Array.prototype.slice.call(board.querySelectorAll("[data-board-column]"));
  }
  function calm() {
    Array.prototype.forEach.call(columns(), function (column) {
      column.classList.remove("board__column--over", "board__column--refused");
    });
  }
  function move(card, target) {
    if (!target) return false;
    if (target.hasAttribute("data-board-done")) {
      say("Done holds closed issues only. Close the issue to move it there.");
      return false;
    }
    if (target === card.closest("[data-board-column]")) return false;
    var form = card.querySelector("[data-board-form]");
    var input = form ? form.querySelector('input[name="status"]') : null;
    if (!form || !input) return false;
    input.value = target.getAttribute("data-board-status") || "";
    form.submit();
    return true;
  }
  Array.prototype.forEach.call(board.querySelectorAll("[data-board-card][draggable]"), function (card) {
    // A new press is a new gesture: whatever the last one was, it is over.
    card.addEventListener("mousedown", function () {
      moving = false;
    });
    card.addEventListener("dragstart", function (event) {
      dragged = card;
      moving = true;
      card.classList.add("board__card--dragging");
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", card.getAttribute("data-number") || "");
      say("Moving " + card.getAttribute("data-repo") + "#" + card.getAttribute("data-number") +
        ". Drop it on a column, or use the left and right arrow keys.");
    });
    card.addEventListener("dragend", function () {
      card.classList.remove("board__card--dragging");
      dragged = null;
      calm();
    });
    // The click that would follow a drag is the one gesture the card must not read twice:
    // a refused drop says why in the hint and stays on the board, so it does not also open
    // the record the reader never asked for.
    card.addEventListener("click", function (event) {
      if (!moving) return;
      event.preventDefault();
      event.stopPropagation();
      moving = false;
    });
    card.addEventListener("keydown", function (event) {
      // The card is the handle. The title link inside it is not: arrowing there must not
      // move a card the reader was only tabbing past.
      if (event.target !== card) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      var all = columns();
      var current = all.indexOf(card.closest("[data-board-column]"));
      if (current < 0) return;
      event.preventDefault();
      move(card, all[current + (event.key === "ArrowRight" ? 1 : -1)]);
    });
  });
  Array.prototype.forEach.call(columns(), function (column) {
    column.addEventListener("dragover", function (event) {
      if (!dragged) return;
      if (column.hasAttribute("data-board-done")) {
        column.classList.add("board__column--refused");
        say("Done holds closed issues only. Close the issue to move it there.");
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      column.classList.add("board__column--over");
    });
    column.addEventListener("dragleave", function () {
      column.classList.remove("board__column--over", "board__column--refused");
    });
    column.addEventListener("drop", function (event) {
      event.preventDefault();
      calm();
      if (dragged) move(dragged, column);
    });
  });
})();`;
