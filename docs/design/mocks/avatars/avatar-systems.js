/* Four procedural avatar systems, deterministic from the handle, two flat colours each.
   This is a comparison; the product keeps exactly one. */

(function () {
  var PALETTES = [
    ["#0f172a", "#ffd166"],
    ["#ffd166", "#0f172a"],
    ["#114b9a", "#a8e6ff"],
    ["#a8e6ff", "#114b9a"],
    ["#0f5132", "#b7f7c9"],
    ["#b7f7c9", "#0f5132"],
    ["#7a1f2b", "#ffd9de"],
    ["#ffd9de", "#7a1f2b"],
    ["#3d2a6b", "#e4d6ff"],
    ["#e4d6ff", "#3d2a6b"],
    ["#0b4f4a", "#9ff2e6"],
    ["#9ff2e6", "#0b4f4a"],
  ];

  function seedOf(text) {
    var h = 0x811c9dc5;
    for (var i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }
  function stream(seed) {
    var a = seed;
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function pick(rand) {
    var p = PALETTES[Math.floor(rand() * PALETTES.length)];
    return { bg: p[0], fg: p[1] };
  }
  function wrap(bg, shapes) {
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100%" height="100%">' +
      '<rect width="100" height="100" fill="' + bg + '"/>' + shapes + "</svg>";
  }
  var TAU = Math.PI * 2;
  function rect(x, y, w, fill) {
    return '<rect x="' + x.toFixed(2) + '" y="' + y.toFixed(2) + '" width="' + w.toFixed(2) + '" height="' + w.toFixed(2) + '" fill="' + fill + '"/>';
  }

  /* 1 — Rose curve, layered. r = cos(kθ) traces k petals; a slow radial wobble makes
     them unequal, and a second copy rotated by half a petal step cuts depth into it. */
  function rose(login) {
    var rand = stream(seedOf(login.toLowerCase()));
    var c = pick(rand);
    var k = 2 + Math.floor(rand() * 4);
    var rot = rand() * TAU;
    var wobble = 0.08 + rand() * 0.14;
    var phase = rand() * TAU;

    function petalPath(kk, r0, phaseShift) {
      var d = "";
      for (var i = 0; i <= 300; i++) {
        var t = (i / 300) * TAU;
        var r = r0 * Math.abs(Math.cos(kk * (t + phaseShift))) * (1 + wobble * Math.cos(3 * t + phase));
        var x = 50 + Math.cos(t) * r;
        var y = 50 + Math.sin(t) * r;
        d += (i ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1);
      }
      return d + "Z";
    }

    var shapes = '<path d="' + petalPath(k, 42, rot) + '" fill="' + c.fg + '"/>';
    shapes += '<path d="' + petalPath(k, 24, rot + Math.PI / (2 * k)) + '" fill="' + c.bg + '"/>';
    shapes += '<path d="' + petalPath(k, 13, rot + Math.PI / k) + '" fill="' + c.fg + '"/>';
    return wrap(c.bg, shapes);
  }

  /* 2 — Superformula, doubled. Parameters are re-rolled until the curve is measurably
     non-circular (radial variance past a threshold), because a Gielis curve loves to come
     out as a blob. Then a second copy, offset a couple of units, cuts into the first. */
  function superformula(login) {
    var rand = stream(seedOf(login.toLowerCase()));
    var c = pick(rand);
    var m, n1, n2, n3, a, b, radii = [], max = 0, ok = false, tries = 0;

    function build() {
      m = 5 + Math.floor(rand() * 8);
      n1 = 0.2 + rand() * 0.9;
      n2 = 0.3 + rand() * 3.2;
      n3 = 0.3 + rand() * 3.2;
      a = 0.7 + rand() * 0.9;
      b = 0.7 + rand() * 0.9;
      radii = [];
      max = 0;
      for (var i = 0; i < 240; i++) {
        var t = (i / 240) * TAU;
        var p1 = Math.pow(Math.abs(Math.cos((m * t) / 4) / a), n2);
        var p2 = Math.pow(Math.abs(Math.sin((m * t) / 4) / b), n3);
        var r = Math.pow(p1 + p2, -1 / n1);
        if (!isFinite(r)) r = 0;
        radii.push(r);
        if (r > max) max = r;
      }
      var mean = 0, i2;
      for (i2 = 0; i2 < radii.length; i2++) mean += radii[i2];
      mean /= radii.length;
      var varSum = 0;
      for (i2 = 0; i2 < radii.length; i2++) varSum += (radii[i2] - mean) * (radii[i2] - mean);
      var cv = Math.sqrt(varSum / radii.length) / mean;
      ok = max > 0 && cv > 0.22 && cv < 0.62 && mean > max * 0.2;
    }

    do { build(); tries++; } while (!ok && tries < 60);

    function path(scale) {
      var d = "";
      for (var j = 0; j <= 240; j++) {
        var r = Math.max(Math.min((radii[j % radii.length] / max) * scale, 56), scale * 0.22);
        var t = (j / 240) * TAU;
        d += (j ? "L" : "M") + (50 + Math.cos(t) * r).toFixed(1) + " " + (50 + Math.sin(t) * r).toFixed(1);
      }
      return d + "Z";
    }

    var ox = rand() * 6 - 3, oy = rand() * 6 - 3;
    var shapes = '<path d="' + path(44) + '" fill="' + c.fg + '" transform="translate(' + ox.toFixed(1) + " " + oy.toFixed(1) + ')"/>';
    shapes += '<path d="' + path(44 * (0.5 + rand() * 0.16)) + '" fill="' + c.bg + '" transform="rotate(' + (rand() * 360).toFixed(0) + ' 50 50)"/>';
    return wrap(c.bg, shapes);
  }

  /* 5 — Pixel field. Mirrored 7×7 of full-cell blocks: a massive pixel, not a texture.
     Density falls off from the middle so the result reads as one cushion, not noise. */
  function pixelField(login) {
    var rand = stream(seedOf(login.toLowerCase()));
    var c = pick(rand);
    var n = 7;
    var size = 100 / n;
    var mid = (n - 1) / 2;
    var shapes = "";
    for (var y = 1; y < n - 1; y++) {
      for (var x = 0; x <= Math.floor(mid); x++) {
        var d = Math.hypot(x - mid, y - mid) / (n * 0.5);
        if (rand() < d * 0.7) continue;
        shapes += rect(x * size, y * size, size, c.fg);
        if (x !== n - 1 - x) shapes += rect((n - 1 - x) * size, y * size, size, c.fg);
      }
    }
    return wrap(c.bg, shapes);
  }

  /* 6 — Pixel glyph. The same grid, but one row is slipped a whole cell and one column
     is dropped: a sprite with a read error, still symmetrical, still on the grid. */
  function pixelGlyph(login) {
    var rand = stream(seedOf(login.toLowerCase()));
    var c = pick(rand);
    var n = 7;
    var size = 100 / n;
    var mid = (n - 1) / 2;
    var slip = 1 + Math.floor(rand() * (n - 2));
    var gap = Math.floor(rand() * (mid + 1));
    var shapes = "";
    for (var y = 1; y < n - 1; y++) {
      for (var x = 0; x <= mid; x++) {
        if (x === gap && y !== slip) continue;
        if (rand() < 0.3) continue;
        var off = y === slip ? size : 0;
        shapes += rect(x * size + off, y * size, size, c.fg);
        if (x !== n - 1 - x) shapes += rect((n - 1 - x) * size + off, y * size, size, c.fg);
      }
    }
    return wrap(c.bg, shapes);
  }

  window.avatarSystems = { rose: rose, superformula: superformula, pixelField: pixelField, pixelGlyph: pixelGlyph };

  document.addEventListener("DOMContentLoaded", function () {
    var nodes = document.querySelectorAll("[data-system]");
    for (var i = 0; i < nodes.length; i++) {
      var fn = window.avatarSystems[nodes[i].getAttribute("data-system")];
      if (fn) nodes[i].innerHTML = fn(nodes[i].getAttribute("data-user"));
    }
  });
})();
