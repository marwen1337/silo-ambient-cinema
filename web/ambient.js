/*
 * Ambient Cinema for Silo
 * https://github.com/marwen1337/silo-ambient-cinema
 *
 * Lights the empty bars around the picture in Silo's web player. Each bar has
 * two layers:
 *
 *   - an edge layer: the outermost pixel columns (or rows) of the picture,
 *     drawn on every frame and stretched across the bar, so the picture
 *     continues seamlessly past its edge;
 *   - a glow layer: a blurred copy of a wider strip of the picture, which
 *     takes over further out and fades to black.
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
    brightness: 55,
    saturation: 130,
    blur: 40,
    updatesPerSecond: 15,
    detectBars: true,
    fullscreenOnly: false,
  };
  var served = /*__SILO_AMBIENT_CONFIG__*/null;
  var config = Object.assign({}, DEFAULTS, served || {});

  var STORAGE_KEY = "silo-ambient-cinema:enabled";
  var ATTR = "data-silo-ambient";
  // Share of the picture the glow copies from the edge it touches.
  var GLOW_SHARE = 0.25;
  // Share of the picture the edge layer copies: a few pixel columns.
  var EDGE_SHARE = 0.0015;
  // Rows (for side bars) or columns (for top/bottom bars) the edge layer
  // keeps. Enough for detail, few enough to stay cheap at every frame.
  var EDGE_RESOLUTION = 270;
  // Vertical softening of the edge layer, in CSS px. The layer is uniform
  // across the bar, so this only blurs along the picture's edge and keeps
  // details there from turning into sharp streaks.
  var EDGE_BLUR = 8;
  // How far the edge layer reaches into the bar before the glow has taken
  // over completely, in CSS px.
  var EDGE_REACH = 90;
  // A bar narrower than this (CSS px) is not worth lighting.
  var MIN_BAR = 4;
  // Weight of the newest frame in the glow; the rest is the previous glow,
  // which takes the edge off cuts without trailing far behind.
  var GLOW_NEW_FRAME_WEIGHT = 0.6;
  var IDLE_POLL_MS = 600;
  var PAUSED_FRAME_MS = 250;
  var DETECT_EVERY_MS = 1000;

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
    sourceEl: null,
    // Bars inside the frame itself (a 4:3 show stored as 16:9), as fractions
    // of the frame. Found by detectContent.
    content: { x0: 0, y0: 0, x1: 1, y1: 1 },
    candidate: null,
    lastDetect: 0,
    lastGlow: 0,
    analysis: null,
    raf: 0,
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
    var fw = w * scale;
    var fh = h * scale;
    return { x: (boxW - fw) / 2, y: (boxH - fh) / 2, w: fw, h: fh };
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
      // itself, the way the <video> would: the <video> still knows the
      // picture's size, so the picture's place follows exactly, at once.
      var cssFit = fit(video.videoWidth, video.videoHeight, r.width, r.height, fitMode);
      var sx = source.width / r.width;
      var sy = source.height / r.height;
      screen = { x: r.left - box.left + cssFit.x, y: r.top - box.top + cssFit.y, w: cssFit.w, h: cssFit.h };
      src = { x: cssFit.x * sx, y: cssFit.y * sy, w: cssFit.w * sx, h: cssFit.h * sy };
      state.geometry = "engine canvas, fitted to " + video.videoWidth + "x" + video.videoHeight;
    } else {
      // No size known: the whole canvas, and detection finds the bars.
      screen = { x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height };
      src = { x: 0, y: 0, w: source.width, h: source.height };
      state.geometry = "engine canvas, size unknown";
    }
    return { box: box, screen: screen, src: src };
  }

  // ----------------------------------------------------- black bar detection

  // Finds bars that are part of the frame itself, such as a 4:3 show stored
  // as a 16:9 file (or a canvas whose picture size is unknown). Only
  // symmetric bars seen twice in a row count, so a dark scene does not make
  // the glow jump.
  function detectContent(source, src) {
    var now = performance.now();
    if (now - state.lastDetect < DETECT_EVERY_MS) return;
    state.lastDetect = now;

    var w = Math.max(32, Math.min(320, Math.round(src.w)));
    var h = Math.max(18, Math.min(180, Math.round((w * src.h) / src.w)));
    if (!state.analysis) state.analysis = document.createElement("canvas");
    var canvas = state.analysis;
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
      // A cross-origin stream cannot be read back; keep the geometry only.
      state.detect = "unreadable: " + (e && e.name ? e.name : e);
      return;
    }

    var DARK = 28;
    // A line is dark when at most 1 % of its pixels are brighter than DARK,
    // so a logo or a subtitle in the bar does not count as picture.
    function bright(i) {
      return 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2] > DARK;
    }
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

    // The first and last lines of picture are usually blended with the
    // bar; start inside them, so the bar's glow covers the blend instead of
    // leaving a dark seam.
    var found = {
      x0: left > 0 ? (left + 1) / w : 0,
      x1: right < w - 1 ? right / w : 1,
      y0: top > 0 ? (top + 1) / h : 0,
      y1: bottom < h - 1 ? bottom / h : 1,
    };
    // Symmetric within 3 % and leaving at least 40 % of the frame.
    if (Math.abs(found.x0 - (1 - found.x1)) > 0.03 || found.x1 - found.x0 < 0.4 || found.x0 < 0.015) {
      found.x0 = 0;
      found.x1 = 1;
    }
    if (Math.abs(found.y0 - (1 - found.y1)) > 0.03 || found.y1 - found.y0 < 0.4 || found.y0 < 0.015) {
      found.y0 = 0;
      found.y1 = 1;
    }

    var c = state.candidate;
    var same =
      c &&
      Math.abs(c.x0 - found.x0) < 0.01 &&
      Math.abs(c.x1 - found.x1) < 0.01 &&
      Math.abs(c.y0 - found.y0) < 0.01 &&
      Math.abs(c.y1 - found.y1) < 0.01;
    state.candidate = found;
    if (same) state.content = found;
    state.detect =
      "content " +
      [found.x0, found.x1, found.y0, found.y1]
        .map(function (v) {
          return v.toFixed(3);
        })
        .join(" ");
  }

  function resetDetection() {
    state.content = { x0: 0, y0: 0, x1: 1, y1: 1 };
    state.candidate = null;
    state.lastDetect = 0;
  }

  // ---------------------------------------------------------------- layers

  var EDGES = ["left", "right", "top", "bottom"];
  var TOWARD_OUTSIDE = { left: "to left", right: "to right", top: "to top", bottom: "to bottom" };

  function mask(el, gradient) {
    el.style.webkitMaskImage = gradient;
    el.style.maskImage = gradient;
  }

  function layerCanvas(edge, kind) {
    var canvas = document.createElement("canvas");
    var sideways = edge === "left" || edge === "right";
    if (kind === "edge") {
      canvas.width = sideways ? 1 : EDGE_RESOLUTION;
      canvas.height = sideways ? EDGE_RESOLUTION : 1;
    } else {
      canvas.width = sideways ? 8 : 32;
      canvas.height = sideways ? 24 : 6;
    }
    // Reach past the band on every side, so the blur's transparent fringe
    // lies outside the band's clip and never shows as a dark seam.
    var reach = kind === "edge" ? EDGE_BLUR * 3 : 0;
    canvas.style.cssText =
      "position:absolute;display:block;left:-" + reach + "px;top:-" + reach + "px;" +
      "width:calc(100% + " + 2 * reach + "px);height:calc(100% + " + 2 * reach + "px)";
    if (kind === "glow") {
      // Mirrored so the glow's inner side repeats the picture's edge, and
      // scaled up so the strong blur does not fade at the band's borders.
      canvas.style.transform = sideways ? "scale(-1.3,1.3)" : "scale(1.3,-1.3)";
    }
    return canvas;
  }

  function createBand(edge) {
    var band = document.createElement("div");
    band.setAttribute(ATTR, edge);
    band.style.cssText = "position:absolute;overflow:hidden;display:none";

    // Glow: further out, soft and darker. Faint at the picture, where the
    // edge layer is, strongest a little way out, fading to black outside.
    var glowBox = document.createElement("div");
    glowBox.style.cssText = "position:absolute;inset:0;overflow:hidden";
    mask(
      glowBox,
      "linear-gradient(" + TOWARD_OUTSIDE[edge] + ", rgba(0,0,0,.85) 0px, #000 " + EDGE_REACH + "px, rgba(0,0,0,.55) 55%, transparent 100%)",
    );
    var glow = layerCanvas(edge, "glow");
    glowBox.appendChild(glow);

    // Edge: the picture's own outermost pixels, full strength at the seam.
    var edgeBox = document.createElement("div");
    edgeBox.style.cssText = "position:absolute;inset:0;overflow:hidden";
    mask(
      edgeBox,
      "linear-gradient(" + TOWARD_OUTSIDE[edge] + ", #000 0px, #000 " + Math.round(EDGE_REACH / 6) + "px, rgba(0,0,0,.5) " + Math.round(EDGE_REACH / 2) + "px, transparent " + EDGE_REACH + "px)",
    );
    var edgeCanvas = layerCanvas(edge, "edge");
    edgeCanvas.style.filter = "blur(" + EDGE_BLUR + "px)";
    edgeBox.appendChild(edgeCanvas);

    band.appendChild(glowBox);
    band.appendChild(edgeBox);
    return {
      el: band,
      glow: glow,
      glowCtx: glow.getContext("2d"),
      glowPrimed: false,
      edge: edgeCanvas,
      edgeCtx: edgeCanvas.getContext("2d"),
      shown: false,
    };
  }

  function applyGlowFilter() {
    var filter =
      "blur(" + config.blur + "px) saturate(" + config.saturation / 100 + ") brightness(" + config.brightness / 100 + ")";
    EDGES.forEach(function (edge) {
      if (state.bands[edge]) state.bands[edge].glow.style.filter = filter;
    });
  }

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
      "position:absolute;inset:0;pointer-events:none;overflow:hidden;opacity:0;transition:opacity .5s ease";
    EDGES.forEach(function (edge) {
      state.bands[edge] = createBand(edge);
      overlay.appendChild(state.bands[edge].el);
    });
    applyGlowFilter();
    container.insertBefore(overlay, video.nextSibling);
    state.overlay = overlay;
    state.container = container;
  }

  function removeOverlay() {
    if (state.overlay && state.overlay.parentElement) {
      state.overlay.parentElement.removeChild(state.overlay);
    }
    state.overlay = null;
    state.container = null;
    state.bands = {};
  }

  // ---------------------------------------------------------------- drawing

  // Positions a band in whole device pixels so its inner side meets the
  // picture without a hairline gap. Returns false when it is too small.
  function place(band, x0, y0, x1, y1) {
    var s = band.el.style;
    if (x1 - x0 < MIN_BAR || y1 - y0 < MIN_BAR) {
      if (band.shown) s.display = "none";
      band.shown = false;
      band.glowPrimed = false;
      return false;
    }
    var dpr = window.devicePixelRatio || 1;
    function snap(v) {
      return Math.round(v * dpr) / dpr;
    }
    x0 = snap(x0);
    y0 = snap(y0);
    x1 = snap(x1);
    y1 = snap(y1);
    if (!band.shown) s.display = "block";
    band.shown = true;
    s.left = x0 + "px";
    s.top = y0 + "px";
    s.width = x1 - x0 + "px";
    s.height = y1 - y0 + "px";
    return true;
  }

  function draw(ctx, canvas, source, sx, sy, sw, sh, alpha) {
    if (!ctx || sw <= 0 || sh <= 0) return false;
    ctx.globalAlpha = alpha;
    try {
      ctx.drawImage(source.el, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
      return true;
    } catch (e) {
      return false; // no decoded frame yet; the next frame retries
    }
  }

  function clampRate(rate) {
    return Math.max(1, Math.min(30, Number(rate) || DEFAULTS.updatesPerSecond));
  }

  function render(container, video, source, now) {
    var frame = frameOf(source, video, container);
    if (config.detectBars) detectContent(source, frame.src);
    var c = state.content;
    var box = frame.box;
    var scr = frame.screen;
    var src = frame.src;
    // The picture on screen and in source pixels, without bars in the frame.
    var px0 = scr.x + c.x0 * scr.w;
    var px1 = scr.x + c.x1 * scr.w;
    var py0 = scr.y + c.y0 * scr.h;
    var py1 = scr.y + c.y1 * scr.h;
    var sx0 = src.x + c.x0 * src.w;
    var sx1 = src.x + c.x1 * src.w;
    var sy0 = src.y + c.y0 * src.h;
    var sy1 = src.y + c.y1 * src.h;
    var sw = sx1 - sx0;
    var sh = sy1 - sy0;
    // On the engine's canvas the picture's outermost pixel is blended with
    // the black around it; sample from just inside.
    var inset = source.el === video ? 0 : 1;
    var edgeW = Math.max(1, sw * EDGE_SHARE);
    var edgeH = Math.max(1, sh * EDGE_SHARE);
    // Bands reach one device pixel under the picture's edge, so rounding
    // can never open a gap between them.
    var overlap = 1 / (window.devicePixelRatio || 1);
    var glowW = sw * GLOW_SHARE;
    var glowH = sh * GLOW_SHARE;

    var glowDue = now - state.lastGlow >= 1000 / clampRate(config.updatesPerSecond);
    if (glowDue) state.lastGlow = now;
    var b = state.bands;
    var all = config.edges === "all";
    var lit = false;

    function paint(band, edgeRect, glowRect) {
      draw(band.edgeCtx, band.edge, source, edgeRect[0], edgeRect[1], edgeRect[2], edgeRect[3], 1);
      if (glowDue || !band.glowPrimed) {
        var weight = band.glowPrimed ? GLOW_NEW_FRAME_WEIGHT : 1;
        if (draw(band.glowCtx, band.glow, source, glowRect[0], glowRect[1], glowRect[2], glowRect[3], weight)) {
          band.glowPrimed = true;
        }
      }
      lit = true;
    }

    // Side bars span the full height; top and bottom bars sit between them.
    if (px0 >= MIN_BAR && place(b.left, 0, 0, px0 + overlap, box.height)) {
      paint(b.left, [sx0 + inset, sy0, edgeW, sh], [sx0, sy0, glowW, sh]);
    } else {
      place(b.left, 0, 0, 0, 0);
    }
    if (box.width - px1 >= MIN_BAR && place(b.right, px1 - overlap, 0, box.width, box.height)) {
      paint(b.right, [sx1 - edgeW - inset, sy0, edgeW, sh], [sx1 - glowW, sy0, glowW, sh]);
    } else {
      place(b.right, 0, 0, 0, 0);
    }
    var innerX0 = Math.max(0, px0);
    var innerX1 = Math.min(box.width, px1);
    if (all && py0 >= MIN_BAR && place(b.top, innerX0, 0, innerX1, py0 + overlap)) {
      paint(b.top, [sx0, sy0 + inset, sw, edgeH], [sx0, sy0, sw, glowH]);
    } else {
      place(b.top, 0, 0, 0, 0);
    }
    if (all && box.height - py1 >= MIN_BAR && place(b.bottom, innerX0, py1 - overlap, innerX1, box.height)) {
      paint(b.bottom, [sx0, sy1 - edgeH - inset, sw, edgeH], [sx0, sy1 - glowH, sw, glowH]);
    } else {
      place(b.bottom, 0, 0, 0, 0);
    }

    var opacity = lit ? "1" : "0";
    if (state.overlay.style.opacity !== opacity) state.overlay.style.opacity = opacity;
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

  // One step: find the player, then draw. Returns the delay before the next
  // step in ms, or 0 to run again on the next animation frame.
  function step(now) {
    var container = findContainer();
    if (!container) {
      if (state.overlay) {
        removeOverlay();
        resetDetection();
      }
      state.reason = "no player found: " + state.match;
      return IDLE_POLL_MS;
    }
    if (container !== state.container) resetDetection();
    var video = videoOf(container);
    if (!video) {
      state.reason = "player has no <video> child";
      return IDLE_POLL_MS;
    }
    ensureOverlay(container, video);
    var source = state.enabled && !document.hidden && fullscreenOk(container) ? sourceOf(video) : null;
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
      return IDLE_POLL_MS;
    }
    if (source.el !== state.sourceEl) {
      // The picture moved between the <video> and the engine's canvas: bars
      // measured on one say nothing about the other.
      resetDetection();
      state.sourceEl = source.el;
    }
    render(container, video, source, now);
    // Every frame while playing, so the edge keeps up with the picture and
    // with window resizes; slower while a paused <video> shows a still.
    return video.paused && source.el === video ? PAUSED_FRAME_MS : 0;
  }

  function loop(now) {
    state.raf = 0;
    var delay = step(now);
    if (delay) {
      state.timer = window.setTimeout(function () {
        state.timer = 0;
        state.raf = window.requestAnimationFrame(loop);
      }, delay);
    } else {
      state.raf = window.requestAnimationFrame(loop);
    }
  }

  function wake() {
    if (state.timer) {
      window.clearTimeout(state.timer);
      state.timer = 0;
    }
    if (!state.raf) state.raf = window.requestAnimationFrame(loop);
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
      detection: state.detect || "not run yet",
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
    toast(value ? TEXT.on : TEXT.off);
    wake();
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
