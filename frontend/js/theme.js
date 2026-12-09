(function () {
  var root = document.documentElement;
  var system = window.matchMedia("(prefers-color-scheme: dark)");
  var next = { system: "light", light: "dark", dark: "system" };

  function apply(setting) {
    root.dataset.themeSetting = setting;
    root.dataset.theme = setting === "system" ? (system.matches ? "dark" : "light") : setting;
  }

  var toggle = document.querySelector(".theme-toggle");
  if (toggle) {
    toggle.addEventListener("click", function () {
      var setting = next[root.dataset.themeSetting] || "light";
      try {
        localStorage.setItem("theme", setting);
      } catch (e) {}
      apply(setting);
    });
  }

  system.addEventListener("change", function () {
    if (root.dataset.themeSetting === "system") apply("system");
  });

  var header = document.querySelector(".site-header");
  var menuBtn = document.querySelector(".menu-toggle");
  if (header && menuBtn) {
    menuBtn.addEventListener("click", function () {
      var open = header.classList.toggle("menu-open");
      menuBtn.setAttribute("aria-expanded", String(open));
    });
  }
})();
