/**
 * The console's two splits (0114): the rail against the records pane, and the records pane
 * against the record.
 *
 * A drag or an arrow key writes a custom property on the console, so the grid and the handle
 * read one number and neither measures the other. The widths are the reader's, kept in
 * `localStorage`; double-click forgets them. The handles are drawn by this script — the
 * `data-console-splits` attribute is what the stylesheet waits for — because without it the
 * widths are the defaults and a handle that cannot move anything is a control that lies.
 */
export const CONSOLE_SPLIT_SCRIPT = `(function () {
  var root = document.querySelector("[data-console]");
  if (!root) return;
  var KEY = "korrekt-console-widths";
  var STEP = 16;
  var part = { rail: ".console-rail", side: ".console-side" };

  function read() {
    try { return JSON.parse(window.localStorage.getItem(KEY) || "{}") || {}; }
    catch (error) { return {}; }
  }
  function write(widths) {
    try { window.localStorage.setItem(KEY, JSON.stringify(widths)); }
    catch (error) { /* storage refused: the width lasts for this page, which is still true */ }
  }
  function measure(name) {
    var node = root.querySelector(part[name]);
    return node ? node.getBoundingClientRect().width : 0;
  }
  function set(name, width, handle) {
    var min = Number(handle.getAttribute("aria-valuemin")) || 160;
    var max = Number(handle.getAttribute("aria-valuemax")) || 560;
    var value = Math.max(min, Math.min(max, Math.round(width)));
    root.style.setProperty("--" + name + "-w", value + "px");
    handle.setAttribute("aria-valuenow", String(value));
    return value;
  }
  function remember(name, handle) {
    var widths = read();
    widths[name] = Number(handle.getAttribute("aria-valuenow"));
    write(widths);
  }

  var handles = Array.prototype.slice.call(root.querySelectorAll("[data-console-split]"));
  if (!handles.length) return;
  var saved = read();
  root.setAttribute("data-console-splits", "");
  Array.prototype.forEach.call(handles, function (handle) {
    var name = handle.getAttribute("data-console-split");
    // The rail grows to the right, the record pane to the left: one sign, two directions.
    var sign = name === "rail" ? 1 : -1;
    var fallback = Number(handle.getAttribute("aria-valuenow")) || 0;
    if (typeof saved[name] === "number") set(name, saved[name], handle);

    var start = null;
    var width = 0;
    handle.addEventListener("pointerdown", function (event) {
      if (event.button !== 0) return;
      start = event.clientX;
      width = measure(name);
      handle.setPointerCapture(event.pointerId);
      root.setAttribute("data-console-dragging", "");
      event.preventDefault();
    });
    handle.addEventListener("pointermove", function (event) {
      if (start === null) return;
      set(name, width + sign * (event.clientX - start), handle);
    });
    function stop(event) {
      if (start === null) return;
      start = null;
      root.removeAttribute("data-console-dragging");
      remember(name, handle);
      if (event && event.pointerId !== undefined &&
        handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
    }
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
    handle.addEventListener("dblclick", function () {
      root.style.removeProperty("--" + name + "-w");
      handle.setAttribute("aria-valuenow", String(fallback));
      var widths = read();
      delete widths[name];
      write(widths);
    });
    handle.addEventListener("keydown", function (event) {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      var step = event.key === "ArrowRight" ? sign * STEP : -sign * STEP;
      set(name, measure(name) + step, handle);
      remember(name, handle);
    });
  });
})();`;
