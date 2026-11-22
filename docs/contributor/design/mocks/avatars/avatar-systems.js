/* Avatars: one superformula generator with five parameter families chosen by the seed.
   Two flat colours, one or two carved cuts, no core. Deterministic from the handle. */

(function () {
  var PALETTES = [
    ["#ffe629", "#0b0f14"],
    ["#0b0f14", "#ffe629"],
    ["#00e676", "#04120a"],
    ["#04120a", "#00e676"],
    ["#0b4dff", "#ffffff"],
    ["#ffffff", "#0b4dff"],
    ["#ff1744", "#fff0f2"],
    ["#fff0f2", "#ff1744"],
    ["#a21caf", "#fff0ff"],
    ["#fff0ff", "#a21caf"],
    ["#00e5ff", "#001416"],
    ["#001416", "#00e5ff"],
  ];

  var FAMILIES = [
    {
      key: "B",
      petals: [5, 12],
      round: [0.2, 1.1],
      width: [0.3, 3.5],
      axis: [0.7, 1.6],
      spread: [0.22, 0.62],
      shift: 3,
      carves: [0.64],
    },
    {
      key: "C",
      petals: [10, 17],
      round: [0.5, 1.2],
      width: [0.4, 2.0],
      axis: [0.8, 1.4],
      spread: [0.18, 0.5],
      shift: 2,
      carves: [0.62],
    },
    {
      key: "D",
      petals: [5, 10],
      round: [0.15, 0.45],
      width: [1.8, 3.8],
      axis: [0.7, 1.3],
      spread: [0.24, 0.7],
      shift: 2,
      carves: [0.66],
    },
    {
      key: "E",
      petals: [4, 9],
      round: [1.0, 1.9],
      width: [0.3, 1.1],
      axis: [0.6, 1.7],
      spread: [0.16, 0.42],
      shift: 4,
      carves: [0.6],
    },
    {
      key: "F",
      petals: [6, 13],
      round: [0.3, 1.0],
      width: [0.4, 2.6],
      axis: [0.7, 1.5],
      spread: [0.2, 0.55],
      shift: 3,
      carves: [0.7, 0.42],
    },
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

  var TAU = Math.PI * 2;
  function between(random, range) {
    return range[0] + random() * (range[1] - range[0]);
  }

  function draw(login) {
    var random = stream(seedOf(String(login).toLowerCase()));
    var pal = PALETTES[Math.floor(random() * PALETTES.length)];
    var bg = pal[0],
      fg = pal[1];
    var family = FAMILIES[Math.floor(random() * FAMILIES.length)];
    var radii = [],
      max = 0;

    for (var attempt = 0; attempt < 80; attempt++) {
      var petals = Math.floor(between(random, family.petals));
      var round = between(random, family.round);
      var width = between(random, family.width);
      var axisA = between(random, family.axis);
      var axisB = between(random, family.axis);
      radii = [];
      max = 0;
      for (var i = 0; i < 240; i++) {
        var t = (i / 240) * TAU;
        var first = Math.pow(
          Math.abs(Math.cos((petals * t) / 4) / axisA),
          width,
        );
        var second = Math.pow(
          Math.abs(Math.sin((petals * t) / 4) / axisB),
          width,
        );
        var r = Math.pow(first + second, -1 / round);
        var value = isFinite(r) ? r : 0;
        radii.push(value);
        if (value > max) max = value;
      }
      var mean = 0,
        k;
      for (k = 0; k < radii.length; k++) mean += radii[k];
      mean /= radii.length;
      var variance = 0;
      for (k = 0; k < radii.length; k++)
        variance += (radii[k] - mean) * (radii[k] - mean);
      var spread = Math.sqrt(variance / radii.length) / mean;
      if (
        max > 0 &&
        spread > family.spread[0] &&
        spread < family.spread[1] &&
        mean > max * 0.2
      )
        break;
    }

    function path(scale) {
      var d = "";
      for (var j = 0; j <= 240; j++) {
        var r = Math.max(
          Math.min((radii[j % radii.length] / max) * scale, 58),
          scale * 0.18,
        );
        var a = (j / 240) * TAU;
        d +=
          (j ? "L" : "M") +
          (50 + Math.cos(a) * r).toFixed(1) +
          " " +
          (50 + Math.sin(a) * r).toFixed(1);
      }
      return d + "Z";
    }

    var dx = ((random() * 2 - 1) * family.shift).toFixed(1);
    var dy = ((random() * 2 - 1) * family.shift).toFixed(1);
    var shapes =
      '<path d="' +
      path(44) +
      '" fill="' +
      fg +
      '" transform="translate(' +
      dx +
      " " +
      dy +
      ')"/>';
    family.carves.forEach(function (carve) {
      shapes +=
        '<path d="' +
        path(44 * carve) +
        '" fill="' +
        bg +
        '" transform="rotate(' +
        (random() * 360).toFixed(0) +
        ' 50 50)"/>';
    });

    var svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100">' +
      '<rect width="100" height="100" fill="' +
      bg +
      '"/>' +
      shapes +
      "</svg>";
    return { svg: svg, family: family.key };
  }

  window.avatarSystems = {
    avatar: function (login) {
      return draw(login).svg;
    },
    family: function (login) {
      return draw(login).family;
    },
  };

  document.addEventListener("DOMContentLoaded", function () {
    var nodes = document.querySelectorAll("[data-user]");
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].innerHTML = draw(nodes[i].getAttribute("data-user")).svg;
    }
  });
})();
