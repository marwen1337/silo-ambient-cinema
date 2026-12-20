/*
 * Ambient Cinema for Silo
 * https://github.com/marwen1337/silo-ambient-cinema
 *
 * Lights the empty bars around the picture in Silo's web player with a
 * blurred, mirrored copy of the picture's edges. The plugin serves this file
 * with the administrator's settings in place of the placeholder below.
 */
(function () {
  "use strict";

  if (window.__siloAmbientCinema) return;

  var DEFAULTS = {
    enabled: true,
    edges: "sides",
    brightness: 55,
    saturation: 130,
    blur: 40,
    updatesPerSecond: 10,
    detectBars: true,
    fullscreenOnly: false,
  };
  var served = /*__SILO_AMBIENT_CONFIG__*/null;
  var config = Object.assign({}, DEFAULTS, served || {});

  var STORAGE_KEY = "silo-ambient-cinema:enabled";
  var ATTR = "data-silo-ambient";
  // Share of the picture each band copies from the edge it touches.
  var EDGE_SHARE = 0.25;
  // A bar narrower than this (CSS px) is not worth lighting.
  var MIN_BAR = 6;
  // Weight of the newest frame in the glow; the rest is the previous glow,
  // which smooths cuts and flicker at low update rates.
  var NEW_FRAME_WEIGHT = 0.4;
  var IDLE_POLL_MS = 700;
  var DETECT_EVERY_MS = 1500;

  var german = /^de\b/i.test(navigator.language || "");
  var TEXT = german
    ? { on: "Kinolicht an", off: "Kinolicht aus" }
    : { on: "Ambient light on", off: "Ambient light off" };

  // ---------------------------------------------------------------- state

  var state = {
    enabled: readEnabled(),
    container: null,
    overlay: null,
    bands: {},
    timer: 0,
    // Detected picture bounds inside the source frame, as fractions.
    content: { x0: 0, y0: 0, x1: 1, y1: 1 },
    candidate: null,
    lastDetect: 0,
    analysis: null,
    toastTimer: 0,
  };

  function readEnabled() {
    try {
      var stored = window.localStorage.getItem(STORAGE_KEY);
      if (stored === "1") return true;
      if (stored === "0") return false;
    } catch (e) {
      /* storage can be unavailable */
    }
    return !!config.enabled;
  }

  function writeEnabled(value) {
    try {
      window.localStorage.setItem(STORAGE_KEY, value ? "1" : "0");
    } catch (e) {
      /* storage can be unavailable */
    }
  }

  // --------------------------------------------------------- player lookup

  // Silo's full player: a fixed, viewport-filling .player-container.hud with
  // the <video> as a direct child. The mini post-roll player and the hidden
  // picture-in-picture host lack one of those classes.
  function findContainer() {
    var video = document.querySelector(".player-container.hud > video");
    if (video) {
      state.match = "player-container";
      return video.parentElement;
    }
    // Fallback for other Silo versions: a <video> whose box covers most of
    // the window is the player, and its parent is the player's frame.
    var videos = document.getElementsByTagName("video");
    var area = window.innerWidth * window.innerHeight;
    for (var i = 0; i < videos.length; i++) {
      var r = videos[i].getBoundingClientRect();
      if (area > 0 && r.width * r.height >= area * 0.6 && videos[i].parentElement) {
        state.match = "large-video";
        return videos[i].parentElement;
      }
    }
    state.match = videos.length ? "no large video (" + videos.length + " found)" : "no video";
    return null;
  }

  function videoOf(container) {
    for (var el = container.firstElementChild; el; el = el.nextElementSibling) {
      if (el.tagName === "VIDEO") return el;
    }
    return null;
  }

  // The element showing the picture. While Silo's browser decode engine
  // plays, its canvas (in the box just before the <video>) shows the picture
  // and the <video> stays a transparent surface, even though it reports
  // frames; this mirrors Silo's own getAmbientSource. Otherwise the <video>.
  function sourceOf(container, video) {
    var surface = video.previousElementSibling;
    while (surface && surface.hasAttribute(ATTR)) surface = surface.previousElementSibling;
    if (surface && surface.tagName === "DIV" && surface.style.display !== "none") {
      var canvases = surface.querySelectorAll("canvas");
      for (var i = 0; i < canvases.length; i++) {
        var c = canvases[i];
        if (c.style.display !== "none" && c.width > 0 && c.height > 0) {
          return { el: c, width: c.width, height: c.height };
        }
      }
    }
    if (video.readyState >= 2 && video.videoWidth > 0 && video.style.visibility !== "hidden") {
      return { el: video, width: video.videoWidth, height: video.videoHeight };
    }
    return null;
  }

  // Where the source's pixels land on screen, relative to the container.
  function frameRect(source, container) {
    var box = container.getBoundingClientRect();
    var r = source.el.getBoundingClientRect();
    var x = r.left - box.left;
    var y = r.top - box.top;
    if (source.el.tagName !== "VIDEO") {
      return { x: x, y: y, w: r.width, h: r.height };
    }
    var fit = window.getComputedStyle(source.el).objectFit;
    var sx = r.width / source.width;
    var sy = r.height / source.height;
    var scale = fit === "cover" ? Math.max(sx, sy) : fit === "fill" ? 0 : Math.min(sx, sy);
    if (!scale) return { x: x, y: y, w: r.width, h: r.height };
    var w = source.width * scale;
    var h = source.height * scale;
    return { x: x + (r.width - w) / 2, y: y + (r.height - h) / 2, w: w, h: h };
  }

  // ----------------------------------------------------- black bar detection

  // Finds bars that are part of the frame itself (a 4:3 show in a 16:9 file,
  // or the decode engine's canvas, which letterboxes the picture itself).
  // Only symmetric bars seen twice in a row are accepted, so a dark scene does
  // not make the glow jump.
  function detectContent(source) {
    var now = performance.now();
    if (now - state.lastDetect < DETECT_EVERY_MS) return;
    state.lastDetect = now;

    var w = 96;
    var h = Math.max(24, Math.min(96, Math.round((w * source.height) / source.width)));
    if (!state.analysis) {
      state.analysis = document.createElement("canvas");
    }
    var canvas = state.analysis;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    var ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    var data;
    try {
      ctx.drawImage(source.el, 0, 0, w, h);
      data = ctx.getImageData(0, 0, w, h).data;
    } catch (e) {
      // A cross-origin stream cannot be read back; keep the geometry only.
      state.detect = "unreadable: " + (e && e.name ? e.name : e);
      return;
    }

    var DARK = 28;
    function luma(i) {
      return 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    }
    function columnDark(x) {
      for (var y = 0; y < h; y++) if (luma((y * w + x) * 4) > DARK) return false;
      return true;
    }
    function rowDark(y) {
      for (var x = 0; x < w; x++) if (luma((y * w + x) * 4) > DARK) return false;
      return true;
    }

    var left = 0;
    while (left < w && columnDark(left)) left++;
    if (left >= w) {
      // All dark: a fade to black, keep what we have. A frame that is always
      // dark here usually means the canvas cannot be read (WebGPU).
      state.detect = "all dark";
      return;
    }
    var right = w - 1;
    while (right > left && columnDark(right)) right--;
    var top = 0;
    while (top < h && rowDark(top)) top++;
    var bottom = h - 1;
    while (bottom > top && rowDark(bottom)) bottom--;

    var found = { x0: left / w, x1: (right + 1) / w, y0: top / h, y1: (bottom + 1) / h };
    // Symmetric within 3 % and leaving at least 40 % of the frame.
    if (Math.abs(found.x0 - (1 - found.x1)) > 0.03 || found.x1 - found.x0 < 0.4) {
      found.x0 = 0;
      found.x1 = 1;
    }
    if (Math.abs(found.y0 - (1 - found.y1)) > 0.03 || found.y1 - found.y0 < 0.4) {
      found.y0 = 0;
      found.y1 = 1;
    }
    // Ignore slivers: a pixel column of encoder noise is not a bar.
    if (found.x0 < 0.02) {
      found.x0 = 0;
      found.x1 = 1;
    }
    if (found.y0 < 0.02) {
      found.y0 = 0;
      found.y1 = 1;
    }

    var c = state.candidate;
    var same =
      c &&
      Math.abs(c.x0 - found.x0) < 0.02 &&
      Math.abs(c.x1 - found.x1) < 0.02 &&
      Math.abs(c.y0 - found.y0) < 0.02 &&
      Math.abs(c.y1 - found.y1) < 0.02;
    state.candidate = found;
    if (same) state.content = found;
    state.detect = "content " + [found.x0, found.x1, found.y0, found.y1].map(function (v) {
      return v.toFixed(3);
    }).join(" ");
  }

  function resetDetection() {
    state.content = { x0: 0, y0: 0, x1: 1, y1: 1 };
    state.candidate = null;
    state.lastDetect = 0;
  }

  // ---------------------------------------------------------------- drawing

  var BAND_SIZE = { side: [8, 24], top: [32, 6] };

  function ensureOverlay(container, video) {
    if (state.overlay && state.overlay.parentElement === container) {
      // Keep it directly above the <video>: over bars that are part of the
      // video itself, under subtitles and controls (which carry a z-index).
      if (video.nextElementSibling !== state.overlay) container.insertBefore(state.overlay, video.nextSibling);
      return;
    }
    removeOverlay();
    var overlay = document.createElement("div");
    overlay.setAttribute(ATTR, "overlay");
    overlay.setAttribute("aria-hidden", "true");
    overlay.style.cssText =
      "position:absolute;inset:0;pointer-events:none;overflow:hidden;opacity:0;transition:opacity .6s ease";
    ["left", "right", "top", "bottom"].forEach(function (edge) {
      var band = document.createElement("div");
      band.setAttribute(ATTR, edge);
      var gradient = {
        left: "to left",
        right: "to right",
        top: "to top",
        bottom: "to bottom",
      }[edge];
      var mask =
        "linear-gradient(" + gradient + ", #000 0%, rgba(0,0,0,.8) 35%, rgba(0,0,0,.35) 70%, transparent 100%)";
      band.style.cssText =
        "position:absolute;overflow:hidden;display:none;-webkit-mask-image:" + mask + ";mask-image:" + mask;
      var canvas = document.createElement("canvas");
      var size = edge === "left" || edge === "right" ? BAND_SIZE.side : BAND_SIZE.top;
      canvas.width = size[0];
      canvas.height = size[1];
      // Mirrored so the band's inner edge repeats the picture's edge, and
      // scaled up so the blur does not fade out at the band's borders.
      var mirror = edge === "left" || edge === "right" ? "scale(-1.25,1.25)" : "scale(1.25,-1.25)";
      canvas.style.cssText = "display:block;width:100%;height:100%;transform:" + mirror;
      band.appendChild(canvas);
      overlay.appendChild(band);
      state.bands[edge] = { el: band, canvas: canvas, ctx: canvas.getContext("2d"), primed: false };
    });
    applyFilter(overlay);
    container.insertBefore(overlay, video.nextSibling);
    state.overlay = overlay;
    state.container = container;
  }

  function applyFilter() {
    var filter =
      "blur(" + config.blur + "px) saturate(" + config.saturation / 100 + ") brightness(" + config.brightness / 100 + ")";
    Object.keys(state.bands).forEach(function (edge) {
      state.bands[edge].canvas.style.filter = filter;
    });
  }

  function removeOverlay() {
    if (state.overlay && state.overlay.parentElement) {
      state.overlay.parentElement.removeChild(state.overlay);
    }
    state.overlay = null;
    state.container = null;
    state.bands = {};
  }

  function place(band, x, y, w, h) {
    var s = band.el.style;
    if (w < MIN_BAR || h < MIN_BAR) {
      s.display = "none";
      band.primed = false;
      return false;
    }
    s.display = "block";
    s.left = x + "px";
    s.top = y + "px";
    s.width = w + "px";
    s.height = h + "px";
    return true;
  }

  function paint(band, source, sx, sy, sw, sh) {
    if (sw < 1 || sh < 1 || !band.ctx) return;
    var ctx = band.ctx;
    ctx.globalAlpha = band.primed ? NEW_FRAME_WEIGHT : 1;
    try {
      ctx.drawImage(source.el, sx, sy, sw, sh, 0, 0, band.canvas.width, band.canvas.height);
      band.primed = true;
    } catch (e) {
      /* no decoded frame yet; the next tick retries */
    }
  }

  function render(container, source) {
    if (config.detectBars) detectContent(source);
    var box = container.getBoundingClientRect();
    var frame = frameRect(source, container);
    var c = state.content;
    // The picture on screen, after removing bars inside the frame.
    var px0 = frame.x + c.x0 * frame.w;
    var px1 = frame.x + c.x1 * frame.w;
    var py0 = frame.y + c.y0 * frame.h;
    var py1 = frame.y + c.y1 * frame.h;
    // The same picture in source pixels.
    var sx0 = c.x0 * source.width;
    var sx1 = c.x1 * source.width;
    var sy0 = c.y0 * source.height;
    var sy1 = c.y1 * source.height;
    var stripW = (sx1 - sx0) * EDGE_SHARE;
    var stripH = (sy1 - sy0) * EDGE_SHARE;
    // Bands reach 1 px over the picture's edge so no seam shows between them.
    var overlap = 1;
    var b = state.bands;
    var lit = false;

    if (place(b.left, 0, 0, Math.max(0, px0) + overlap, box.height)) {
      paint(b.left, source, sx0, sy0, stripW, sy1 - sy0);
      lit = true;
    }
    if (place(b.right, px1 - overlap, 0, Math.max(0, box.width - px1) + overlap, box.height)) {
      paint(b.right, source, sx1 - stripW, sy0, stripW, sy1 - sy0);
      lit = true;
    }
    var all = config.edges === "all";
    var innerX = Math.max(0, px0);
    var innerW = Math.min(box.width, px1) - innerX;
    if (all && place(b.top, innerX, 0, innerW, Math.max(0, py0) + overlap)) {
      paint(b.top, source, sx0, sy0, sx1 - sx0, stripH);
      lit = true;
    } else if (!all) {
      place(b.top, 0, 0, 0, 0);
    }
    if (all && place(b.bottom, innerX, py1 - overlap, innerW, Math.max(0, box.height - py1) + overlap)) {
      paint(b.bottom, source, sx0, sy1 - stripH, sx1 - sx0, stripH);
      lit = true;
    } else if (!all) {
      place(b.bottom, 0, 0, 0, 0);
    }
    state.overlay.style.opacity = lit ? "1" : "0";
    state.last = {
      lit: lit,
      source: source.el.tagName.toLowerCase() + " " + source.width + "x" + source.height,
      container: Math.round(box.width) + "x" + Math.round(box.height),
      picture: [px0, py0, px1, py1].map(Math.round).join(","),
    };
  }

  // ------------------------------------------------------------------ loop

  function fullscreenOk(container) {
    if (!config.fullscreenOnly) return true;
    var fs = document.fullscreenElement || document.webkitFullscreenElement;
    return !!fs && (fs === container || fs.contains(container));
  }

  function tick() {
    state.timer = 0;
    var container = findContainer();
    if (!container) {
      if (state.overlay) {
        removeOverlay();
        resetDetection();
      }
      state.reason = "no player found: " + state.match;
      schedule(IDLE_POLL_MS);
      return;
    }
    if (container !== state.container) resetDetection();
    var video = videoOf(container);
    if (!video) {
      state.reason = "player has no <video> child";
      schedule(IDLE_POLL_MS);
      return;
    }
    ensureOverlay(container, video);
    var source = state.enabled && !document.hidden && fullscreenOk(container) ? sourceOf(container, video) : null;
    state.reason = !state.enabled
      ? "switched off (A key)"
      : document.hidden
        ? "tab hidden"
        : !fullscreenOk(container)
          ? "waiting for fullscreen"
          : !source
            ? "no picture yet (video readyState " + video.readyState + ", no visible engine canvas)"
            : "drawing";
    if (!source) {
      state.overlay.style.opacity = "0";
      schedule(IDLE_POLL_MS);
      return;
    }
    if (source.el !== state.sourceEl) {
      // The picture moved between the <video> and the engine's canvas: bars
      // measured on one say nothing about the other.
      resetDetection();
      state.sourceEl = source.el;
    }
    render(container, source);
    var rate = Math.max(1, Math.min(30, Number(config.updatesPerSecond) || DEFAULTS.updatesPerSecond));
    // A paused picture does not change; a slow tick still follows seeks.
    schedule(video.paused ? 500 : 1000 / rate);
  }

  function schedule(ms) {
    if (state.timer) window.clearTimeout(state.timer);
    state.timer = window.setTimeout(function () {
      window.requestAnimationFrame(tick);
    }, ms);
  }

  // ------------------------------------------------------------ diagnose

  // window.__siloAmbientCinema.diagnose() in the console of the Silo page
  // (or ambientDebug() on the Cinema page) explains why nothing is drawn.
  function diagnose() {
    var container = findContainer();
    var video = container ? videoOf(container) : null;
    var info = {
      version: config.version || "dev",
      config: config,
      enabled: state.enabled,
      status: state.reason || "starting",
      player: state.match,
      overlay: !!(state.overlay && state.overlay.isConnected),
      overlayOpacity: state.overlay ? state.overlay.style.opacity : null,
      last: state.last || null,
      detection: state.detect || "not run yet",
    };
    if (container) {
      info.containerClass = container.className;
      info.containerChildren = Array.prototype.map.call(container.children, function (el) {
        return el.tagName.toLowerCase() + (el.getAttribute(ATTR) ? "[ambient " + el.getAttribute(ATTR) + "]" : "");
      }).join(" ");
    }
    if (video) {
      info.video = {
        readyState: video.readyState,
        size: video.videoWidth + "x" + video.videoHeight,
        objectFit: window.getComputedStyle(video).objectFit,
        visibility: window.getComputedStyle(video).visibility,
        src: (video.currentSrc || "").split(":")[0] || "none",
      };
      var surface = video.previousElementSibling;
      if (surface && surface.tagName === "DIV") {
        info.engine = {
          display: surface.style.display || "shown",
          canvases: Array.prototype.map.call(surface.querySelectorAll("canvas"), function (c) {
            return c.width + "x" + c.height + (c.style.display === "none" ? " hidden" : "");
          }),
        };
      }
    }
    return info;
  }

  // ---------------------------------------------------------------- toggle

  function isTyping(target) {
    if (!target || !(target instanceof Element)) return false;
    if (target.isContentEditable) return true;
    var tag = target.tagName;
    if (tag === "TEXTAREA" || tag === "SELECT") return true;
    if (tag === "INPUT") {
      var type = (target.getAttribute("type") || "text").toLowerCase();
      return ["button", "checkbox", "radio", "range", "submit", "reset", "color", "file", "image"].indexOf(type) < 0;
    }
    return false;
  }

  function toast(text) {
    var container = state.container || findContainer();
    if (!container) return;
    var el = container.querySelector("[" + ATTR + '="toast"]');
    if (!el) {
      el = document.createElement("div");
      el.setAttribute(ATTR, "toast");
      el.setAttribute("role", "status");
      el.style.cssText =
        "position:absolute;top:24px;left:50%;transform:translateX(-50%);z-index:60;pointer-events:none;" +
        "padding:8px 16px;border-radius:999px;background:rgba(0,0,0,.72);color:#fff;" +
        "font:500 14px/1.4 system-ui,sans-serif;transition:opacity .3s ease;opacity:0";
      container.appendChild(el);
    }
    el.textContent = text;
    el.style.opacity = "1";
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(function () {
      el.style.opacity = "0";
    }, 1400);
  }

  function setEnabled(value) {
    state.enabled = value;
    writeEnabled(value);
    toast(value ? TEXT.on : TEXT.off);
    schedule(0);
  }

  window.addEventListener(
    "keydown",
    function (event) {
      if (event.key !== "a" && event.key !== "A") return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
      if (isTyping(event.target) || !findContainer()) return;
      setEnabled(!state.enabled);
    },
    true,
  );

  document.addEventListener("visibilitychange", function () {
    schedule(document.hidden ? IDLE_POLL_MS : 0);
  });
  document.addEventListener("fullscreenchange", function () {
    schedule(0);
  });

  window.__siloAmbientCinema = {
    version: config.version || "dev",
    config: config,
    toggle: function () {
      setEnabled(!state.enabled);
    },
    isEnabled: function () {
      return state.enabled;
    },
    diagnose: diagnose,
  };

  if (window.console && console.info) {
    console.info("[Ambient Cinema] " + (config.version || "dev") + " loaded. Diagnose: __siloAmbientCinema.diagnose()");
  }
  schedule(0);
})();
