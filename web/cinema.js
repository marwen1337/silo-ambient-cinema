/*
 * Ambient Cinema for Silo: the Cinema page.
 *
 * Silo offers plugins no way to add a script to its own web app, but a plugin
 * page lives on Silo's origin. This page shows the whole Silo app in a
 * full-window frame and adds ambient.js to it. Same origin means the frame's
 * own Content-Security-Policy (script-src 'self') allows the script.
 *
 * The page mirrors the app's current location into its own #fragment, so a
 * reload or a bookmark returns to the same place.
 */
(function () {
  "use strict";

  // Opened inside the app's own frame (the sidebar entry clicked within the
  // Cinema page): show the app there instead of a frame in a frame.
  if (window.top !== window.self) {
    window.location.replace("/");
    return;
  }

  var frame = document.getElementById("silo");
  var here = window.location.pathname;
  var base = here.slice(0, here.lastIndexOf("/") + 1);
  var scriptURL = base + "ambient.js";
  var SCRIPT_ID = "silo-ambient-cinema-script";

  // Pages for signed-out visitors. A sign-in provider usually refuses to be
  // framed, so these open as the normal app, which returns here afterwards
  // through the sidebar or a bookmark.
  var SIGNED_OUT = [
    "/login",
    "/activate",
    "/setup",
    "/signup",
    "/invite",
    "/reset-password",
    "/sign-in-link",
    "/forgot-password",
  ];

  function isSignedOutPage(path) {
    return SIGNED_OUT.some(function (prefix) {
      return path === prefix || path.indexOf(prefix + "/") === 0;
    });
  }

  // Only paths of the app itself: no other origin, no API or plugin URLs.
  function appPath(candidate) {
    if (!candidate || candidate.charAt(0) !== "/" || candidate.charAt(1) === "/" || candidate.charAt(1) === "\\") {
      return "/";
    }
    if (candidate.indexOf("/api/") === 0) return "/";
    return candidate;
  }

  function pathFromHash() {
    var hash = window.location.hash;
    return appPath(hash ? hash.slice(1) : "/");
  }

  function leave(path) {
    window.location.replace(appPath(path));
  }

  function inject() {
    var doc;
    try {
      doc = frame.contentDocument;
    } catch (e) {
      doc = null;
    }
    if (!doc) {
      // The frame went to another origin, most likely a sign-in provider.
      leave("/");
      return;
    }
    if (doc.URL === "about:blank" || doc.getElementById(SCRIPT_ID) || !doc.head) return;
    var script = doc.createElement("script");
    script.id = SCRIPT_ID;
    script.src = scriptURL;
    doc.head.appendChild(script);
  }

  var last = null;

  function sync() {
    var loc;
    try {
      loc = frame.contentWindow.location;
      if (loc.origin !== window.location.origin) throw new Error("cross-origin");
    } catch (e) {
      leave("/");
      return;
    }
    if (loc.href === "about:blank") return;
    var path = loc.pathname + loc.search + loc.hash;
    if (isSignedOutPage(loc.pathname)) {
      leave(path);
      return;
    }
    if (path !== last) {
      last = path;
      window.history.replaceState(null, "", "#" + path);
    }
    try {
      var title = frame.contentDocument.title;
      if (title && document.title !== title) document.title = title;
    } catch (e) {
      /* ignore */
    }
  }

  frame.addEventListener("load", function () {
    inject();
    sync();
    try {
      frame.contentWindow.focus();
    } catch (e) {
      /* ignore */
    }
  });

  window.addEventListener("hashchange", function () {
    var wanted = pathFromHash();
    if (wanted === last) return;
    last = wanted;
    try {
      frame.contentWindow.location.replace(wanted);
    } catch (e) {
      frame.src = wanted;
    }
  });

  // Typed in the console of the Cinema page: what the script in the frame sees.
  window.ambientDebug = function () {
    try {
      var api = frame.contentWindow.__siloAmbientCinema;
      if (!api) {
        var loaded = !!frame.contentDocument.getElementById(SCRIPT_ID);
        return loaded
          ? "ambient.js is in the Silo frame but did not start. Check the console for errors and that " + scriptURL + " loads."
          : "ambient.js was not added to the Silo frame yet.";
      }
      return api.diagnose ? api.diagnose() : "ambient.js is too old to diagnose.";
    } catch (e) {
      return "The Silo frame cannot be read: " + e;
    }
  };

  var start = pathFromHash();
  if (isSignedOutPage(start.split(/[?#]/)[0])) {
    leave(start);
    return;
  }
  last = start;
  frame.src = start;
  window.setInterval(sync, 400);
})();
