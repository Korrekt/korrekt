/* One header, built from a description, so it cannot drift between pages.
   A page declares <body data-ctx="repo|user|settings|org|admin" data-active="...">
   and gets the same chrome: same heights, same type, same colours. */

(function () {
  var I = {
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4.3-4.3"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    bell: '<path d="M18 8a6 6 0 1 0-12 0c0 6-2 7-2 7h16s-2-1-2-7"/><path d="M13.7 20a2 2 0 0 1-3.4 0"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M19 5l-1.5 1.5M6.5 17.5 5 19"/>',
    moon: '<path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5Z"/>',
    chev: '<path d="m6 9 6 6 6-6"/>',
    code: '<path d="m9 18-6-6 6-6M15 6l6 6-6 6"/>',
    issue: '<circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/>',
    pull: '<circle cx="6" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h5a2 2 0 0 1 2 2v6M6 9v6"/><path d="m16 17 4-3-4-3"/>',
    play: '<circle cx="12" cy="12" r="9"/><path d="m10 8 6 4-6 4Z"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    book: '<path d="M4 5a2 2 0 0 1 2-2h11v18H6a2 2 0 0 0-2 2Z"/><path d="M8 7h6"/>',
    lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
    people:
      '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 5.2a3.5 3.5 0 0 1 0 6.6M17.5 20a6.4 6.4 0 0 0-1.6-4.2"/>',
    org: '<rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="13" width="8" height="8" rx="2"/><path d="M11 7h4a2 2 0 0 1 2 2v4"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    gear: '<circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2 2 2 0 1 1-4 0 1.7 1.7 0 0 0-2.9-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3 15a2 2 0 1 1 0-4 1.7 1.7 0 0 0 1.4-2.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 10 4a2 2 0 1 1 4 0 1.7 1.7 0 0 0 2.9 1.4l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.7 1.7 0 0 0 21 11a2 2 0 1 1 0 4Z"/>',
    shield: '<path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6Z"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 8-8 3 3-3 3 2 2-3 3-2-2-2 2"/>',
    home: '<path d="m4 10 8-7 8 7v10a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1Z"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    tag: '<path d="M3 12V5a2 2 0 0 1 2-2h7l9 9-9 9Z"/><circle cx="8" cy="8" r="1.5"/>',
    star: '<path d="m12 3 2.9 6 6.1.9-4.5 4.4 1.1 6.1L12 17.5 6.4 20.4l1.1-6.1L3 9.9 9.1 9Z"/>',
    fork: '<circle cx="6" cy="5" r="2.5"/><circle cx="18" cy="5" r="2.5"/><circle cx="12" cy="19" r="2.5"/><path d="M6 7.5v3a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3v-3M12 13.5V16"/>',
    file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/>',
    folder:
      '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
    check: '<path d="m5 13 4 4L19 7"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
    comment: '<path d="M21 12a8 8 0 0 1-8 8H8l-4 3v-5.5A8 8 0 1 1 21 12Z"/>',
    branch:
      '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="8" r="3"/><path d="M6 9v6M18 11a6 6 0 0 1-6 6H9"/>',
    history:
      '<path d="M3 12a9 9 0 1 0 3-6.7M3 4v5h5"/><path d="M12 8v4.5l3 2"/>',
    external:
      '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5"/>',
    open: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.2" fill="currentColor" stroke="none"/>',
    shut: '<circle cx="12" cy="12" r="9"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
    commit:
      '<circle cx="12" cy="12" r="4" fill="currentColor" stroke="none"/><path d="M12 3v5M12 16v5M3 12h5M16 12h5"/>',
    merged:
      '<circle cx="6" cy="6" r="3"/><circle cx="18" cy="18" r="3"/><path d="M6 9v3a3 3 0 0 0 3 3h6"/><path d="m15 12 3 3-3 3"/>',
  };

  function icon(name, size) {
    return (
      '<svg width="' +
      (size || 20) +
      '" height="' +
      (size || 20) +
      '" viewBox="0 0 24 24" fill="none" ' +
      'stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      (I[name] || "") +
      "</svg>"
    );
  }

  /* ---- avatar: the superformula study, provisional until one is chosen ---- */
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
  var TAU = Math.PI * 2;
  /* Avatars: one superformula generator, five parameter families chosen by the seed.
     One or two background carves, no core. The product uses the same algorithm. */
  var FAMILIES = [
    {
      petals: [5, 12],
      round: [0.2, 1.1],
      width: [0.3, 3.5],
      axis: [0.7, 1.6],
      spread: [0.22, 0.62],
      shift: 3,
      carves: [0.64],
    },
    {
      petals: [10, 17],
      round: [0.5, 1.2],
      width: [0.4, 2.0],
      axis: [0.8, 1.4],
      spread: [0.18, 0.5],
      shift: 2,
      carves: [0.62],
    },
    {
      petals: [5, 10],
      round: [0.15, 0.45],
      width: [1.8, 3.8],
      axis: [0.7, 1.3],
      spread: [0.24, 0.7],
      shift: 2,
      carves: [0.66],
    },
    {
      petals: [4, 9],
      round: [1.0, 1.9],
      width: [0.3, 1.1],
      axis: [0.6, 1.7],
      spread: [0.16, 0.42],
      shift: 4,
      carves: [0.6],
    },
    {
      petals: [6, 13],
      round: [0.3, 1.0],
      width: [0.4, 2.6],
      axis: [0.7, 1.5],
      spread: [0.2, 0.55],
      shift: 3,
      carves: [0.7, 0.42],
    },
  ];

  function faceSVG(login) {
    var random = stream(seedOf(String(login).toLowerCase()));
    var pal = PALETTES[Math.floor(random() * PALETTES.length)];
    var bg = pal[0],
      fg = pal[1];
    var family = FAMILIES[Math.floor(random() * FAMILIES.length)];
    var radii = [],
      max = 0;

    for (var attempt = 0; attempt < 80; attempt++) {
      var petals = Math.floor(
        family.petals[0] + random() * (family.petals[1] - family.petals[0]),
      );
      var round =
        family.round[0] + random() * (family.round[1] - family.round[0]);
      var width =
        family.width[0] + random() * (family.width[1] - family.width[0]);
      var axisA = family.axis[0] + random() * (family.axis[1] - family.axis[0]);
      var axisB = family.axis[0] + random() * (family.axis[1] - family.axis[0]);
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

    return (
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" role="img" aria-label="' +
      login +
      '">' +
      '<rect width="100" height="100" fill="' +
      bg +
      '"/>' +
      shapes +
      "</svg>"
    );
  }

  function seedAvatars(root) {
    var nodes = (root || document).querySelectorAll("[data-user]");
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.getAttribute("data-seeded") === "1") continue;
      el.innerHTML = faceSVG(el.getAttribute("data-user"));
      el.setAttribute("data-seeded", "1");
    }
  }

  /* ---- contexts: the second row is whatever belongs to where you are ---- */
  var CONTEXTS = {
    repo: {
      kind: "repository",
      glyph: "book",
      name: "octocat",
      slash: "/",
      leaf: "enroute-041",
      tabs: [
        { id: "code", label: "Code", icon: "code", href: "repo.html" },
        {
          id: "issues",
          label: "Issues",
          icon: "issue",
          count: 12,
          href: "issues.html",
        },
        {
          id: "pulls",
          label: "Pull requests",
          icon: "pull",
          count: 3,
          href: "pull.html",
        },
        { id: "actions", label: "Actions", icon: "play", href: "#" },
        { id: "insights", label: "Insights", icon: "chart", href: "#" },
      ],
    },
    user: {
      kind: "user",
      glyph: "user",
      name: "@sefaxalma",
      tabs: [
        { id: "overview", label: "Overview", icon: "home", href: "#" },
        {
          id: "repos",
          label: "Repositories",
          icon: "book",
          count: 24,
          href: "#",
        },
        { id: "activity", label: "Activity", icon: "history", href: "#" },
        { id: "stars", label: "Stars", icon: "star", count: 87, href: "#" },
      ],
    },
    settings: {
      kind: "settings",
      glyph: "gear",
      name: "Your settings",
      tabs: [
        { id: "account", label: "Account", icon: "user", href: "#" },
        { id: "access", label: "Access", icon: "key", href: "settings.html" },
        { id: "billing", label: "Billing", icon: "tag", href: "#" },
      ],
    },
    org: {
      kind: "organisation",
      glyph: "org",
      name: "octocat",
      tabs: [
        { id: "overview", label: "Overview", icon: "home", href: "#" },
        {
          id: "repos",
          label: "Repositories",
          icon: "book",
          count: 18,
          href: "#",
        },
        { id: "teams", label: "Teams", icon: "people", count: 4, href: "#" },
        { id: "people", label: "People", icon: "user", count: 9, href: "#" },
        { id: "orgsettings", label: "Settings", icon: "gear", href: "#" },
      ],
    },
    admin: {
      kind: "instance admin",
      glyph: "shield",
      name: "korrekt",
      tabs: [
        { id: "admin", label: "Overview", icon: "grid", href: "#" },
        { id: "users", label: "Users", icon: "people", count: 9, href: "#" },
        {
          id: "repos",
          label: "Repositories",
          icon: "book",
          count: 18,
          href: "#",
        },
        { id: "tokens", label: "Tokens", icon: "key", href: "#" },
      ],
    },
  };

  var ME = { login: "sefaxalma", name: "Sefa Alma" };

  function theme() {
    var preset = document.documentElement.getAttribute("data-theme");
    if (preset) return preset;
    var saved = null;
    try {
      saved = localStorage.getItem("korrekt-theme");
    } catch (e) {}
    var t =
      saved ||
      (window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches
        ? "dusk"
        : "light");
    document.documentElement.setAttribute("data-theme", t);
    return t;
  }

  function buildHeader(ctxId, activeId) {
    var ctx = CONTEXTS[ctxId];
    if (!ctx) return "";
    var tabs = ctx.tabs
      .map(function (t) {
        var current = t.id === activeId ? ' aria-current="page"' : "";
        return (
          '<a class="tab" href="' +
          t.href +
          '"' +
          current +
          ">" +
          icon(t.icon, 18) +
          "<span>" +
          t.label +
          "</span>" +
          (t.count
            ? '<span class="tab__count num">' + t.count + "</span>"
            : "") +
          "</a>"
        );
      })
      .join("");

    return (
      "" +
      '<header class="header">' +
      '<div class="header__top wrap">' +
      '<a class="brand" href="repo.html" aria-label="Korrekt">' +
      '<span class="brand__mark">K</span>' +
      '<span class="brand__word">Korrekt</span>' +
      "</a>" +
      '<a class="context" href="#">' +
      icon(ctx.glyph, 17) +
      '<span class="context__name">' +
      ctx.name +
      "</span>" +
      (ctx.slash ? '<span class="context__sep">' + ctx.slash + "</span>" : "") +
      (ctx.leaf ? '<span class="context__leaf">' + ctx.leaf + "</span>" : "") +
      icon("chev", 16) +
      "</a>" +
      '<label class="search">' +
      '<span class="search__icon">' +
      icon("search", 18) +
      "</span>" +
      '<input type="search" placeholder="Search repositories, issues, people" aria-label="Search">' +
      "<kbd>/</kbd>" +
      "</label>" +
      '<div class="header__tools">' +
      '<button class="icon-btn" aria-label="Create new">' +
      icon("plus", 20) +
      "</button>" +
      '<button class="icon-btn" aria-label="Notifications">' +
      icon("bell", 20) +
      '<span class="icon-btn__dot"></span></button>' +
      '<button class="icon-btn theme-switch" aria-label="Switch theme">' +
      icon("moon", 20) +
      "</button>" +
      '<button class="me avatar-btn" aria-label="Your account">' +
      '<span class="avatar" data-user="' +
      ME.login +
      '"></span>' +
      "</button>" +
      "</div>" +
      "</div>" +
      '<nav class="header__bottom wrap" aria-label="Sections"><div class="tabs">' +
      tabs +
      "</div></nav>" +
      "</header>"
    );
  }

  function paintIcons(root) {
    var nodes = (root || document).querySelectorAll("[data-icon]");
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].innerHTML = icon(
        nodes[i].getAttribute("data-icon"),
        Number(nodes[i].getAttribute("data-icon-size")) || 18,
      );
    }
  }

  function mount() {
    theme();
    var slot = document.getElementById("site-header");
    if (slot) {
      var ctx = document.body.getAttribute("data-ctx") || "repo";
      var active = document.body.getAttribute("data-active") || "";
      slot.outerHTML = buildHeader(ctx, active);
      var btn = document.querySelector(".theme-switch");
      if (btn) {
        paint(btn);
        btn.addEventListener("click", function () {
          var next =
            document.documentElement.getAttribute("data-theme") === "dusk"
              ? "light"
              : "dusk";
          document.documentElement.setAttribute("data-theme", next);
          try {
            localStorage.setItem("korrekt-theme", next);
          } catch (e) {}
          paint(btn);
        });
      }
    }
    paintIcons(document);
    seedAvatars(document);
  }
  function paint(btn) {
    var dusk = document.documentElement.getAttribute("data-theme") === "dusk";
    btn.innerHTML = icon(dusk ? "sun" : "moon", 20);
  }

  window.korrekt = {
    icon: icon,
    faceSVG: faceSVG,
    seedAvatars: seedAvatars,
    paintIcons: paintIcons,
    theme: theme,
  };
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", mount);
  else mount();
})();
