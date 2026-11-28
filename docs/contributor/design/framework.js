/* One header, built from a description, so it cannot drift between pages.
   A page declares <body data-ctx="repo|user|settings|org|admin" data-active="...">
   and gets the same chrome: same heights, same type, same colours. */

(function () {
  /* Icons live in icons.js: one library, one grid, one stroke. The product words
     (`open`, `pull`, `comment`) are aliases in the library, not drawings here. */
  var ICONS = window.KorrektIcons;

  function icon(name, size) {
    return ICONS ? ICONS.svg(name, size) : "";
  }

  /* ---- avatar: the superformula study, provisional until one is chosen ---- */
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
      var petals = Math.floor(family.petals[0] + random() * (family.petals[1] - family.petals[0]));
      var round = family.round[0] + random() * (family.round[1] - family.round[0]);
      var width = family.width[0] + random() * (family.width[1] - family.width[0]);
      var axisA = family.axis[0] + random() * (family.axis[1] - family.axis[0]);
      var axisB = family.axis[0] + random() * (family.axis[1] - family.axis[0]);
      radii = [];
      max = 0;
      for (var i = 0; i < 240; i++) {
        var t = (i / 240) * TAU;
        var first = Math.pow(Math.abs(Math.cos((petals * t) / 4) / axisA), width);
        var second = Math.pow(Math.abs(Math.sin((petals * t) / 4) / axisB), width);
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
      for (k = 0; k < radii.length; k++) variance += (radii[k] - mean) * (radii[k] - mean);
      var spread = Math.sqrt(variance / radii.length) / mean;
      if (max > 0 && spread > family.spread[0] && spread < family.spread[1] && mean > max * 0.2)
        break;
    }

    function path(scale) {
      var d = "";
      for (var j = 0; j <= 240; j++) {
        var r = Math.max(Math.min((radii[j % radii.length] / max) * scale, 58), scale * 0.18);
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
      '<path d="' + path(44) + '" fill="' + fg + '" transform="translate(' + dx + " " + dy + ')"/>';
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

  /* ---- menus: a <details> needs no script; these are the only two habits it adds ----
     A panel that floats over the page should close when the reader clicks somewhere else,
     and Escape should close it and put focus back on the trigger so the next Tab resumes
     where the reader left off. Nothing here opens a menu: the summary already does. */
  function seedMenus(root) {
    var menus = Array.prototype.slice.call((root || document).querySelectorAll("details.menu"));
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
  }

  /* ---- contexts: the second row is whatever belongs to where you are ---- */
  var CONTEXTS = {
    /* The instance's own front page: five sections, no Admin. Admin is an account action,
       so it lives in the account menu with Settings, not beside Repositories where a
       visitor is told about a door they cannot open. */
    home: {
      kind: "instance",
      glyph: "globe",
      name: "All repositories",
      tabs: [
        { id: "home", label: "Home", icon: "home", href: "home-workbench.html" },
        { id: "repos", label: "Repositories", icon: "book", href: "repo.html" },
        {
          id: "issues",
          label: "Issues",
          icon: "issue",
          count: 31,
          href: "console-cross-issues.html",
        },
        { id: "pulls", label: "Pull requests", icon: "pull", count: 6, href: "console-pulls.html" },
        { id: "groups", label: "Groups", icon: "people", href: "#" },
      ],
    },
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
          href: "console-issues.html",
        },
        {
          id: "pulls",
          label: "Pull requests",
          icon: "pull",
          count: 12,
          href: "console-pulls.html",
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
      (window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches ? "dusk" : "light");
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
          (t.count ? '<span class="tab__count num">' + t.count + "</span>" : "") +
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
      '<details class="menu scope">' +
      '<summary class="menu__trigger context">' +
      icon(ctx.glyph, 17) +
      '<span class="context__name">' +
      ctx.name +
      "</span>" +
      (ctx.slash ? '<span class="context__sep">' + ctx.slash + "</span>" : "") +
      (ctx.leaf ? '<span class="context__leaf">' + ctx.leaf + "</span>" : "") +
      icon("chev", 16) +
      "</summary>" +
      '<div class="menu__panel scope__panel">' +
      '<p class="menu__label">Scope</p>' +
      '<div class="menu__group">' +
      '<a class="menu__item" href="repo.html">' +
      icon("globe", 16) +
      "<span>All repositories</span>" +
      "</a>" +
      '<a class="menu__item" href="#" aria-current="page">' +
      icon("repo", 16) +
      "<span>octocat/enroute-041</span>" +
      '<span class="scope__check" aria-label="Current scope">' +
      icon("check", 16) +
      "</span>" +
      "</a>" +
      '<a class="menu__item" href="#">' +
      icon("repo", 16) +
      "<span>octocat/korrekt</span>" +
      '<span class="scope__lock" aria-label="Private repository">' +
      icon("lock", 14) +
      "</span>" +
      "</a>" +
      "</div>" +
      "</div>" +
      "</details>" +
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
    // File and folder types are a second library on purpose: their colours name the
    // language, which a single-stroke glyph cannot do (file-icons.js).
    var files = (root || document).querySelectorAll("[data-file-icon]");
    if (!window.KorrektFileIcons) return;
    for (var j = 0; j < files.length; j++) {
      files[j].innerHTML = window.KorrektFileIcons.svg(
        files[j].getAttribute("data-file-icon"),
        Number(files[j].getAttribute("data-file-icon-size")) || 18,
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
            document.documentElement.getAttribute("data-theme") === "dusk" ? "light" : "dusk";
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
    seedMenus(document);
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
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
  else mount();
})();
