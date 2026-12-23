/*
 * Ambient Cinema for Silo
 * https://github.com/marwen1337/silo-ambient-cinema
 *
 * Lights the empty bars around the picture in Silo's web player with the
 * picture's average colour: a radial gradient from the middle of the screen
 * whose end lies beyond the screen's corners, so every part of the bars has
 * colour. Every few seconds the colour is measured again from a tiny copy of
 * the frame and the gradient fades to it.
 *
 * The gradient lies over the player and leaves out exactly the picture, so
 * it also covers bars that are part of the video itself or that Silo's
 * browser decode engine paints black.
 *
 * The plugin serves this file with the administrator's settings in place of
 * the placeholder below.
 */
(function () {
  "use strict";

  if (window.__siloAmbientCinema) return;

  var DEFAULTS = {
    enabled: true,
    edges: "sides",
    brightness: 90,
    saturation: 130,
    updateInterval: 3,
    fadeSeconds: 2,
    detectBars: true,
    fullscreenOnly: false,
  };
  var served = /*__SILO_AMBIENT_CONFIG__*/null;
  var config = Object.assign({}, DEFAULTS, served || {});

  var STORAGE_KEY = "silo-ambient-cinema:enabled";
  var ATTR = "data-silo-ambient";
  // How often the cut-out follows the picture (resizes, a new episode).
  // Cheap: a few rectangles and no pixels.
  var GEOMETRY_MS = 250;
  var IDLE_POLL_MS = 600;
  // The gradient: full colour in the middle of the screen, a fifth of it at
  // its end, which lies a whole screen width and height from the middle and
  // so well beyond every corner.
  var GRADIENT = "radial-gradient(ellipse 100% 100% at 50% 50%, #000 0%, rgba(0,0,0,.2) 100%)";

  // Dithering against banding: dark gradients have only a few 8-bit steps,
  // which show as rings. A faint, static noise at one noise pixel per device
  // pixel breaks the steps' edges up. NOISE_OPACITY of a texture spread
  // around mid-grey moves each pixel by about two levels at most.
  var NOISE_SIZE = 128;
  var NOISE_OPACITY = 0.03;

  // Silo sets <html lang> to the viewer's interface language.
  function german() {
    return /^de\b/i.test(document.documentElement.lang || navigator.language || "");
  }
  function text(key) {
    var de = { on: "Kinolicht an", off: "Kinolicht aus", item: "Kinolicht" };
    var en = { on: "Ambient light on", off: "Ambient light off", item: "Ambient light" };
    return (german() ? de : en)[key];
  }

  // ---------------------------------------------------------------- state

  var state = {
    enabled: readEnabled(),
    container: null,
    overlay: null,
    sourceEl: null,
    // Bars inside the frame itself (a 4:3 show stored as 16:9), as fractions
    // of the frame. Found by measure().
    content: { x0: 0, y0: 0, x1: 1, y1: 1 },
    candidate: null,
    lastMeasure: 0,
    measures: 0,
    color: null,
    sample: null,
    clip: "",
    timer: 0,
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

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function seconds(value, fallback, lo, hi) {
    var n = Number(value);
    return clamp(isFinite(n) ? n : fallback, lo, hi);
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
  function sourceOf(video) {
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

  // Fits a w×h picture into a box the way object-fit does.
  function fit(w, h, boxW, boxH, mode) {
    if (!(w > 0 && h > 0 && boxW > 0 && boxH > 0) || mode === "fill") {
      return { x: 0, y: 0, w: boxW, h: boxH };
    }
    var scale = mode === "cover" ? Math.max(boxW / w, boxH / h) : Math.min(boxW / w, boxH / h);
    return { x: (boxW - w * scale) / 2, y: (boxH - h * scale) / 2, w: w * scale, h: h * scale };
  }

  // Where the picture is: on screen (CSS px, relative to the container) and
  // in the source's own pixels. Both before removing bars inside the frame.
  function frameOf(source, video, container) {
    var box = container.getBoundingClientRect();
    var r = source.el.getBoundingClientRect();
    var fitMode = window.getComputedStyle(video).objectFit;
    var screen;
    var src;
    if (source.el === video) {
      var f = fit(source.width, source.height, r.width, r.height, fitMode);
      screen = { x: r.left - box.left + f.x, y: r.top - box.top + f.y, w: f.w, h: f.h };
      src = { x: 0, y: 0, w: source.width, h: source.height };
      state.geometry = "video " + fitMode;
    } else if (video.videoWidth > 0 && video.videoHeight > 0) {
      // The engine's canvas fills the player and letterboxes the picture
      // itself the way the <video> would, and the <video> still knows the
      // picture's size, so the picture's place follows exactly.
      var cssFit = fit(video.videoWidth, video.videoHeight, r.width, r.height, fitMode);
      var sx = source.width / r.width;
      var sy = source.height / r.height;
      screen = { x: r.left - box.left + cssFit.x, y: r.top - box.top + cssFit.y, w: cssFit.w, h: cssFit.h };
      src = { x: cssFit.x * sx, y: cssFit.y * sy, w: cssFit.w * sx, h: cssFit.h * sy };
      state.geometry = "engine canvas, fitted to " + video.videoWidth + "x" + video.videoHeight;
    } else {
      // No size known: the whole canvas, and measure() finds the bars.
      screen = { x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height };
      src = { x: 0, y: 0, w: source.width, h: source.height };
      state.geometry = "engine canvas, size unknown";
    }
    return { box: box, screen: screen, src: src };
  }

  // -------------------------------------------------------- colour and bars

  // Reads one small copy of the frame: its average colour and, if enabled,
  // black bars that are part of the frame itself (a 4:3 show stored as a
  // 16:9 file). Bars count only when seen twice in a row, so a dark scene
  // does not make the picture's outline jump.
  function measure(source, src) {
    var detect = config.detectBars;
    // Bar detection wants more columns and rows than the colour does.
    var w = detect ? 160 : 32;
    var h = detect ? 90 : 18;
    if (!state.sample) state.sample = document.createElement("canvas");
    var canvas = state.sample;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    var ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    var data;
    try {
      ctx.drawImage(source.el, src.x, src.y, src.w, src.h, 0, 0, w, h);
      data = ctx.getImageData(0, 0, w, h).data;
    } catch (e) {
      // A stream from another origin cannot be read back.
      state.detect = "unreadable: " + (e && e.name ? e.name : e);
      return;
    }

    var c = state.content;
    if (detect) {
      var found = findBars(data, w, h);
      if (found) {
        var prev = state.candidate;
        var same =
          prev &&
          Math.abs(prev.x0 - found.x0) < 0.01 &&
          Math.abs(prev.x1 - found.x1) < 0.01 &&
          Math.abs(prev.y0 - found.y0) < 0.01 &&
          Math.abs(prev.y1 - found.y1) < 0.01;
        state.candidate = found;
        if (same) state.content = c = found;
      }
    }

    // Average over the picture only, leaving its own black bars out.
    var x0 = Math.floor(c.x0 * w);
    var x1 = Math.ceil(c.x1 * w);
    var y0 = Math.floor(c.y0 * h);
    var y1 = Math.ceil(c.y1 * h);
    var r = 0;
    var g = 0;
    var b = 0;
    var n = 0;
    for (var y = y0; y < y1; y++) {
      for (var x = x0; x < x1; x++) {
        var i = (y * w + x) * 4;
        r += data[i];
        g += data[i + 1];
        b += data[i + 2];
        n++;
      }
    }
    if (!n) return;
    state.color = grade(r / n, g / n, b / n);
    state.detect =
      "colour " +
      state.color +
      ", picture " +
      [c.x0, c.x1, c.y0, c.y1]
        .map(function (v) {
          return v.toFixed(3);
        })
        .join(" ");
  }

  // Bars inside the frame as fractions, or null for an all-dark frame (a
  // fade to black), which keeps what was found before.
  function findBars(data, w, h) {
    var DARK = 28;
    function bright(i) {
      return 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2] > DARK;
    }
    // A line is dark when at most 1 % of it is brighter than DARK, so a logo
    // or a subtitle in a bar does not count as picture.
    function columnDark(x) {
      var count = 0;
      for (var y = 0; y < h; y++) if (bright((y * w + x) * 4)) count++;
      return count <= h * 0.01;
    }
    function rowDark(y) {
      var count = 0;
      for (var x = 0; x < w; x++) if (bright((y * w + x) * 4)) count++;
      return count <= w * 0.01;
    }
    var left = 0;
    while (left < w && columnDark(left)) left++;
    if (left >= w) return null;
    var right = w - 1;
    while (right > left && columnDark(right)) right--;
    var top = 0;
    while (top < h && rowDark(top)) top++;
    var bottom = h - 1;
    while (bottom > top && rowDark(bottom)) bottom--;
    var found = { x0: left / w, x1: (right + 1) / w, y0: top / h, y1: (bottom + 1) / h };
    // Symmetric within 3 %, leaving at least 40 % of the frame, and wider
    // than a sliver of encoder noise.
    if (Math.abs(found.x0 - (1 - found.x1)) > 0.03 || found.x1 - found.x0 < 0.4 || found.x0 < 0.015) {
      found.x0 = 0;
      found.x1 = 1;
    }
    if (Math.abs(found.y0 - (1 - found.y1)) > 0.03 || found.y1 - found.y0 < 0.4 || found.y0 < 0.015) {
      found.y0 = 0;
      found.y1 = 1;
    }
    return found;
  }

  // Applies the saturation and brightness settings to an average colour.
  function grade(r, g, b) {
    var gray = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    var sat = clamp(Number(config.saturation) || 100, 0, 300) / 100;
    var lum = clamp(Number(config.brightness) || 100, 0, 200) / 100;
    function ch(v) {
      return Math.round(clamp((gray + (v - gray) * sat) * lum, 0, 255));
    }
    return "rgb(" + ch(r) + ", " + ch(g) + ", " + ch(b) + ")";
  }

  function resetPicture() {
    state.content = { x0: 0, y0: 0, x1: 1, y1: 1 };
    state.candidate = null;
    state.lastMeasure = 0;
    state.measures = 0;
  }

  // ---------------------------------------------------------------- overlay

  function ensureOverlay(container, video) {
    if (state.overlay && state.overlay.parentElement === container) {
      // Keep it directly above the <video>: over bars that are part of the
      // video itself or painted by the decode engine, under subtitles and
      // controls (which carry a z-index).
      if (video.nextElementSibling !== state.overlay) container.insertBefore(state.overlay, video.nextSibling);
      return;
    }
    removeOverlay();
    var overlay = document.createElement("div");
    overlay.setAttribute(ATTR, "overlay");
    overlay.setAttribute("aria-hidden", "true");
    var fade = seconds(config.fadeSeconds, DEFAULTS.fadeSeconds, 0, 30);
    overlay.style.cssText =
      "position:absolute;inset:0;pointer-events:none;opacity:0;" +
      "background-color:" + (state.color || "rgb(0, 0, 0)") + ";" +
      "transition:opacity .6s ease, background-color " + fade + "s ease";
    overlay.style.webkitMaskImage = GRADIENT;
    overlay.style.maskImage = GRADIENT;
    var tile = noiseTile();
    if (tile) {
      var dither = document.createElement("div");
      var size = NOISE_SIZE / (window.devicePixelRatio || 1);
      dither.style.cssText =
        "position:absolute;inset:0;opacity:" + NOISE_OPACITY + ";" +
        "background-image:url(" + tile + ");background-size:" + size + "px " + size + "px;" +
        "image-rendering:pixelated";
      overlay.appendChild(dither);
    }
    container.insertBefore(overlay, video.nextSibling);
    state.overlay = overlay;
    state.container = container;
    state.clip = "";
  }

  var noiseURL = null;

  // A tile of triangular-distributed grey noise, made once.
  function noiseTile() {
    if (noiseURL !== null) return noiseURL;
    noiseURL = "";
    try {
      var canvas = document.createElement("canvas");
      canvas.width = NOISE_SIZE;
      canvas.height = NOISE_SIZE;
      var ctx = canvas.getContext("2d");
      var img = ctx.createImageData(NOISE_SIZE, NOISE_SIZE);
      for (var i = 0; i < img.data.length; i += 4) {
        var v = Math.round((Math.random() + Math.random()) * 127.5);
        img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
        img.data[i + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
      noiseURL = canvas.toDataURL("image/png");
    } catch (e) {
      /* no dithering then */
    }
    return noiseURL;
  }

  function removeOverlay() {
    if (state.overlay && state.overlay.parentElement) {
      state.overlay.parentElement.removeChild(state.overlay);
    }
    state.overlay = null;
    state.container = null;
  }

  // Cuts the picture out of the overlay: the whole screen minus the picture
  // (minus the picture's whole column with "sides", so only side bars glow).
  // Returns whether any bar is big enough to light.
  function cutOut(box, x0, y0, x1, y1) {
    var dpr = window.devicePixelRatio || 1;
    function snap(v) {
      return Math.round(v * dpr) / dpr;
    }
    var W = box.width;
    var H = box.height;
    x0 = clamp(snap(x0), 0, W);
    x1 = clamp(snap(x1), 0, W);
    y0 = clamp(snap(y0), 0, H);
    y1 = clamp(snap(y1), 0, H);
    var all = config.edges === "all";
    if (!all) {
      y0 = 0;
      y1 = H;
    }
    var MIN_BAR = 4;
    var lit = x0 >= MIN_BAR || W - x1 >= MIN_BAR || (all && (y0 >= MIN_BAR || H - y1 >= MIN_BAR));
    var clip =
      "polygon(evenodd, 0px 0px, " + W + "px 0px, " + W + "px " + H + "px, 0px " + H + "px, 0px 0px, " +
      x0 + "px " + y0 + "px, " + x0 + "px " + y1 + "px, " + x1 + "px " + y1 + "px, " + x1 + "px " + y0 + "px, " +
      x0 + "px " + y0 + "px)";
    if (clip !== state.clip) {
      state.overlay.style.clipPath = clip;
      state.overlay.style.webkitClipPath = clip;
      state.clip = clip;
    }
    return lit;
  }

  // ------------------------------------------------------------------ loop

  function fullscreenOk(container) {
    if (!config.fullscreenOnly) return true;
    var fs = document.fullscreenElement || document.webkitFullscreenElement;
    return !!fs && (fs === container || fs.contains(container));
  }

  function setOpacity(value) {
    if (state.overlay && state.overlay.style.opacity !== value) state.overlay.style.opacity = value;
  }

  // One step: find the player, place the cut-out, and every few seconds
  // measure the colour. Returns the delay before the next step in ms.
  function step() {
    var container = findContainer();
    if (!container) {
      if (state.overlay) {
        removeOverlay();
        resetPicture();
      }
      state.reason = "no player found: " + state.match;
      return IDLE_POLL_MS;
    }
    if (container !== state.container) resetPicture();
    var video = videoOf(container);
    if (!video) {
      state.reason = "player has no <video> child";
      return IDLE_POLL_MS;
    }
    ensureOverlay(container, video);
    var source = state.enabled && !document.hidden && fullscreenOk(container) ? sourceOf(video) : null;
    state.reason = !state.enabled
      ? "switched off (A key or More menu)"
      : document.hidden
        ? "tab hidden"
        : !fullscreenOk(container)
          ? "waiting for fullscreen"
          : !source
            ? "no picture yet (video readyState " + video.readyState + ", no visible engine canvas)"
            : "drawing";
    if (!source) {
      setOpacity("0");
      return IDLE_POLL_MS;
    }
    if (source.el !== state.sourceEl) {
      // The picture moved between the <video> and the engine's canvas: bars
      // measured on one say nothing about the other.
      resetPicture();
      state.sourceEl = source.el;
    }

    var frame = frameOf(source, video, container);
    var now = performance.now();
    var interval = seconds(config.updateInterval, DEFAULTS.updateInterval, 0.5, 60) * 1000;
    // Measure soon after the start (twice, so bars in the frame are
    // confirmed quickly), then at the configured interval.
    var due = state.measures >= 2 && state.color ? interval : 400;
    if (now - state.lastMeasure >= due) {
      state.lastMeasure = now;
      state.measures++;
      measure(source, frame.src);
      if (state.color && state.overlay.style.backgroundColor !== state.color) {
        state.overlay.style.backgroundColor = state.color;
      }
    }

    var c = state.content;
    var scr = frame.screen;
    var picture = [scr.x + c.x0 * scr.w, scr.y + c.y0 * scr.h, scr.x + c.x1 * scr.w, scr.y + c.y1 * scr.h];
    var lit = cutOut(frame.box, picture[0], picture[1], picture[2], picture[3]) && !!state.color;
    setOpacity(lit ? "1" : "0");
    state.last = {
      lit: lit,
      source: source.el.tagName.toLowerCase() + " " + source.width + "x" + source.height,
      container: Math.round(frame.box.width) + "x" + Math.round(frame.box.height),
      picture: picture.map(Math.round).join(","),
    };
    return GEOMETRY_MS;
  }

  function loop() {
    state.timer = window.setTimeout(loop, step());
  }

  // Runs a step now, for changes that should show at once (a resize, the
  // A key, fullscreen).
  function wake() {
    if (state.timer) window.clearTimeout(state.timer);
    state.timer = window.setTimeout(loop, 0);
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
      geometry: state.geometry || null,
      overlay: !!(state.overlay && state.overlay.isConnected),
      overlayOpacity: state.overlay ? state.overlay.style.opacity : null,
      last: state.last || null,
      measured: state.detect || "not yet",
    };
    if (container) {
      info.containerClass = container.className;
      info.containerChildren = Array.prototype.map
        .call(container.children, function (el) {
          return el.tagName.toLowerCase() + (el.getAttribute(ATTR) ? "[ambient " + el.getAttribute(ATTR) + "]" : "");
        })
        .join(" ");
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
      while (surface && surface.hasAttribute(ATTR)) surface = surface.previousElementSibling;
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
    toast(text(value ? "on" : "off"));
    syncMenuItems();
    wake();
  }

  // ----------------------------------------------------------- menu item

  // A switch in the player's More menu, right below Silo's "Fill screen",
  // built like Silo's own items so it looks and works like them (arrow keys
  // included: the menu finds its items when a key is pressed).
  var MENU_ATTR = "data-silo-ambient-menu";
  var SUN_PATHS = [
    "M12 2v2",
    "M12 20v2",
    "m4.93 4.93 1.41 1.41",
    "m17.66 17.66 1.41 1.41",
    "M2 12h2",
    "M20 12h2",
    "m6.34 17.66-1.41 1.41",
    "m19.07 4.93-1.41 1.41",
  ];

  function sunIcon(model) {
    var NS = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(NS, "svg");
    // Same size, stroke and classes as Silo's icon beside it.
    Array.prototype.forEach.call(model.attributes, function (a) {
      svg.setAttribute(a.name, a.value);
    });
    svg.setAttribute("class", "lucide lucide-sun");
    var circle = document.createElementNS(NS, "circle");
    circle.setAttribute("cx", "12");
    circle.setAttribute("cy", "12");
    circle.setAttribute("r", "4");
    svg.appendChild(circle);
    SUN_PATHS.forEach(function (d) {
      var path = document.createElementNS(NS, "path");
      path.setAttribute("d", d);
      svg.appendChild(path);
    });
    return svg;
  }

  function addMenuItems() {
    var icons = document.querySelectorAll(".player-menu-surface svg.lucide-scaling");
    for (var i = 0; i < icons.length; i++) {
      var fill = icons[i].closest('[role="menuitemcheckbox"]');
      if (!fill || !fill.parentNode) continue;
      var next = fill.nextElementSibling;
      if (next && next.hasAttribute(MENU_ATTR)) continue;
      var item = document.createElement("button");
      item.type = "button";
      item.setAttribute("role", "menuitemcheckbox");
      item.setAttribute(MENU_ATTR, "");
      item.className = fill.className;
      var iconBox = document.createElement("span");
      iconBox.setAttribute("aria-hidden", "true");
      var fillIconBox = icons[i].parentElement;
      iconBox.className = fillIconBox ? fillIconBox.className : "hud-item-icon";
      iconBox.appendChild(sunIcon(icons[i]));
      var label = document.createElement("span");
      label.textContent = text("item");
      var toggle = document.createElement("span");
      toggle.setAttribute("aria-hidden", "true");
      var fillSwitch = fill.querySelector(".hud-switch");
      toggle.className = fillSwitch ? fillSwitch.className : "hud-switch";
      item.appendChild(iconBox);
      item.appendChild(label);
      item.appendChild(toggle);
      item.addEventListener("click", function (event) {
        // Stay open, like Fill screen, and keep the click from Silo's player.
        event.stopPropagation();
        setEnabled(!state.enabled);
      });
      fill.parentNode.insertBefore(item, fill.nextSibling);
    }
    syncMenuItems();
  }

  function syncMenuItems() {
    var items = document.querySelectorAll("[" + MENU_ATTR + "]");
    for (var i = 0; i < items.length; i++) {
      items[i].setAttribute("aria-checked", state.enabled ? "true" : "false");
    }
  }

  // Menus open and close at any time; add the item whenever one appears.
  // The observer runs before the next paint, so the menu never shows
  // without it.
  new MutationObserver(addMenuItems).observe(document.documentElement, { childList: true, subtree: true });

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

  document.addEventListener("visibilitychange", wake);
  document.addEventListener("fullscreenchange", wake);
  window.addEventListener("resize", wake);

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
  wake();
})();
