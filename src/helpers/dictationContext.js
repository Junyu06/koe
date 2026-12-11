// Context gathered for one dictation: what was on screen when it started and
// which apps and windows the user went through just before. Cleanup reads it
// so it can spell names, files and terms the speaker means.
//
// One screenshot is taken when the renderer starts a recording (`begin`) and
// another when it stops (`end`); when the window and the picture did not
// change in between, only the first is kept. Everything is handed over once
// (`take`). Window titles and screenshots are private: they stay in memory and
// are dropped after one take or after STALE_MS. Only with debug logging on are
// they written next to the debug log, so a dictation can be checked against
// what was captured.

const { SwitchHistory } = require("./appSwitchHistory");
const windowCapture = require("./windowCapture");
const screenContextCapture = require("./screenContextCapture");
const debugLogger = require("./debugLogger");
const fs = require("fs");
const path = require("path");

const STALE_MS = 10 * 60_000;
const SCOPES = new Set(["window", "cursor", "all"]);
const MIN_EDGE = 512;
const MAX_EDGE = 2048;
// Start and end shots count as the same picture when fewer than this share of
// thumbnail pixels changed: a blinking caret or a few typed letters, not a
// scroll or a new message.
const SAME_PICTURE_MAX_CHANGED = 0.01;
const THUMB_WIDTH = 160;
const PIXEL_DELTA = 24;

function clampEdge(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 1280;
  return Math.min(MAX_EDGE, Math.max(MIN_EDGE, Math.round(n)));
}

function describeWindow(entry) {
  if (!entry) return null;
  return {
    app: entry.app || "",
    title: entry.title || "",
    windowId: entry.windowId || 0,
    pid: entry.pid || 0,
  };
}

/**
 * Share of pixels that differ between two JPEGs, compared as small thumbnails,
 * or null when they cannot be compared.
 */
function changedShare(a, b) {
  try {
    const { nativeImage } = require("electron");
    const thumb = (image) => {
      const img = nativeImage.createFromBuffer(Buffer.from(image.data, "base64"));
      if (img.isEmpty()) return null;
      const small = img.resize({ width: THUMB_WIDTH, quality: "good" });
      return { size: small.getSize(), bitmap: small.toBitmap() };
    };
    const ta = thumb(a);
    const tb = thumb(b);
    if (!ta || !tb) return null;
    if (ta.size.width !== tb.size.width || ta.size.height !== tb.size.height) return 1;
    const pixels = ta.size.width * ta.size.height;
    let changed = 0;
    for (let i = 0; i < pixels * 4; i += 4) {
      if (
        Math.abs(ta.bitmap[i] - tb.bitmap[i]) > PIXEL_DELTA ||
        Math.abs(ta.bitmap[i + 1] - tb.bitmap[i + 1]) > PIXEL_DELTA ||
        Math.abs(ta.bitmap[i + 2] - tb.bitmap[i + 2]) > PIXEL_DELTA
      ) {
        changed += 1;
      }
    }
    return pixels ? changed / pixels : null;
  } catch {
    return null;
  }
}

function sameWindow(a, b) {
  if (!a || !b) return !a && !b;
  if (a.windowId > 0 || b.windowId > 0) return a.windowId === b.windowId;
  return a.pid === b.pid;
}

function defaultDebugDir() {
  try {
    const { app } = require("electron");
    return path.join(app.getPath("userData"), "logs", "screen-context");
  } catch {
    return null;
  }
}

class DictationContext {
  constructor({
    now = () => Date.now(),
    capture = windowCapture.captureImages,
    compare = changedShare,
    debugDir = defaultDebugDir,
  } = {}) {
    this.now = now;
    this.capture = capture;
    this.compare = compare;
    this.debugDir = debugDir;
    this.history = new SwitchHistory();
    this.pending = new Map();
    this.nextId = 1;
    this.loggedCaptureError = new Set();
  }

  noteFocus(front) {
    if (!front || !front.pid) return;
    this.history.add(front, this.now());
  }

  current() {
    return this.history.all().at(-1) || null;
  }

  /**
   * Starts collecting context for one dictation and returns its id.
   * `screenshots`: { scope: "window"|"cursor"|"all", includePrevious, maxEdge } or null.
   */
  begin({ screenshots = null } = {}) {
    this._dropStale();
    const id = this.nextId++;
    const startedAt = this.now();
    const current = this.current();
    const previous = current ? this.history.previousWindow(current) : null;
    const imagesPromise = screenshots
      ? this._timedCapture(id, "start", screenshots, current, previous)
      : Promise.resolve({ images: [], captureMs: 0 });
    this.pending.set(id, {
      startedAt,
      current,
      previous,
      screenshots,
      imagesPromise,
      endPromise: null,
      endWindow: null,
    });
    return id;
  }

  /**
   * The recording stopped: takes the end screenshot, with the same scope as the
   * start one and of the window focused now. Only the first call counts.
   */
  end(id) {
    const entry = this.pending.get(id);
    if (!entry || !entry.screenshots || entry.endPromise) return;
    entry.endWindow = this.current();
    entry.endPromise = this._timedCapture(
      id,
      "end",
      { ...entry.screenshots, includePrevious: false },
      entry.endWindow,
      null
    );
  }

  _timedCapture(id, role, screenshots, current, previous) {
    const started = this.now();
    return this._captureImages(screenshots, current, previous, role)
      .then((images) => {
        const captureMs = this.now() - started;
        debugLogger.debug("Dictation screenshots captured", {
          id,
          role,
          scope: screenshots.scope,
          labels: images.map((image) => image.label),
          captureMs,
        });
        return { images, captureMs };
      })
      .catch((error) => {
        debugLogger.debug("Dictation screenshots failed", { id, role, error: error?.message });
        return { images: [], captureMs: this.now() - started };
      });
  }

  /**
   * Hands over what `begin` collected: the windows, recent switches and the
   * screenshots (waiting for them at most `waitMs`). Each id is taken once.
   */
  async take(id, { switchMinutes = 5, switchCount = 6, waitMs = 3000 } = {}) {
    const entry = this.pending.get(id);
    if (!entry) return null;
    // A dictation that never reported its stop still gets its end shot.
    this.end(id);
    this.pending.delete(id);
    const waitStarted = this.now();
    const none = { images: [], captureMs: null };
    const deadline = new Promise((resolve) => setTimeout(resolve, Math.max(0, waitMs)));
    const settled = (promise) =>
      promise ? Promise.race([promise, deadline.then(() => none)]) : Promise.resolve(none);
    const [start, finish] = await Promise.all([
      settled(entry.imagesPromise),
      settled(entry.endPromise),
    ]);
    const startShots = start.images.filter((image) => image.label === "start");
    const previousShots = start.images.filter((image) => image.label === "previous");
    const { keepEnd, changed } = this._compareEnds(entry, startShots, finish.images);
    const images = [...startShots, ...(keepEnd ? finish.images : []), ...previousShots];
    debugLogger.debug("Dictation screenshots ready", {
      id,
      startCaptureMs: start.captureMs,
      endCaptureMs: finish.captureMs,
      sameWindow: sameWindow(entry.current, entry.endWindow),
      changedShare: changed,
      endKept: keepEnd,
      sent: images.map((image) => image.label),
      waitedMs: this.now() - waitStarted,
    });
    this._saveForDebug(id, entry, images);
    const switches = this.history.recent(entry.startedAt, switchMinutes, switchCount).map((s) => ({
      app: s.app || "",
      title: s.title || "",
      windowId: s.windowId || 0,
      agoMs: Math.max(0, entry.startedAt - s.t),
    }));
    return {
      startedAt: entry.startedAt,
      current: describeWindow(entry.current),
      end: entry.endWindow ? describeWindow(entry.endWindow) : null,
      previous: describeWindow(entry.previous),
      switches,
      images,
    };
  }

  /**
   * Whether the end shots add anything: they do unless the focused window is
   * the same and every picture is nearly unchanged.
   */
  _compareEnds(entry, startShots, endShots) {
    if (!endShots.length) return { keepEnd: false, changed: null };
    if (!startShots.length) return { keepEnd: true, changed: null };
    if (!sameWindow(entry.current, entry.endWindow) || startShots.length !== endShots.length) {
      return { keepEnd: true, changed: null };
    }
    let changed = 0;
    for (let i = 0; i < startShots.length; i++) {
      const share = this.compare(startShots[i], endShots[i]);
      if (share === null || share === undefined) return { keepEnd: true, changed: null };
      changed = Math.max(changed, share);
    }
    return { keepEnd: changed >= SAME_PICTURE_MAX_CHANGED, changed };
  }

  /** Debug logging only: keeps the screenshots and windows of one dictation on disk. */
  _saveForDebug(id, entry, images) {
    if (!debugLogger.isDebugEnabled()) return;
    const dir = this.debugDir?.();
    if (!dir) return;
    try {
      fs.mkdirSync(dir, { recursive: true });
      const stamp = new Date(entry.startedAt).toISOString().replace(/[:.]/g, "-");
      const files = images.map((image) => {
        const file = path.join(dir, `${stamp}-${id}-${image.label}.jpg`);
        fs.writeFileSync(file, Buffer.from(image.data, "base64"));
        return path.basename(file);
      });
      debugLogger.debug("Dictation context taken", {
        id,
        files,
        current: describeWindow(entry.current),
        previous: describeWindow(entry.previous),
        waitedMs: this.now() - entry.startedAt,
      });
    } catch (error) {
      debugLogger.debug("Dictation screenshots not saved", { error: error?.message });
    }
  }

  discard(id) {
    this.pending.delete(id);
  }

  _dropStale() {
    const cutoff = this.now() - STALE_MS;
    for (const [id, entry] of this.pending) {
      if (entry.startedAt < cutoff) this.pending.delete(id);
    }
  }

  async _captureImages(options, current, previous, role = "start") {
    const scope = SCOPES.has(options.scope) ? options.scope : "window";
    const maxEdge = clampEdge(options.maxEdge);
    const items = [];
    if (scope === "window" && current?.windowId > 0) {
      items.push({ kind: "window", windowId: current.windowId, label: role });
    } else if (scope === "all") {
      items.push({ kind: "display", which: "all", label: role });
    } else {
      items.push({ kind: "display", which: "cursor", label: role });
    }
    if (options.includePrevious && previous?.windowId > 0) {
      items.push({ kind: "window", windowId: previous.windowId, label: "previous" });
    }

    const result = await this.capture({ items, maxEdge, quality: 0.7 }, { timeoutMs: 6000 });
    if (result === null) {
      // No ScreenCaptureKit helper (not macOS, or not built): Electron's own
      // capture of the display under the cursor.
      const shot = await screenContextCapture.captureActiveDisplay();
      return shot ? [{ label: role, mediaType: shot.mediaType, data: shot.data }] : [];
    }
    for (const error of result.errors || []) {
      const code = error?.code || "error";
      if (!this.loggedCaptureError.has(code)) {
        this.loggedCaptureError.add(code);
        debugLogger.info("Dictation screenshot unavailable", { code });
      }
    }
    return (result.images || []).map((image) => ({
      label: image.label,
      mediaType: "image/jpeg",
      data: image.jpegBase64,
      width: image.width,
      height: image.height,
    }));
  }
}

function registerDictationContextIpc(ipcMain, context) {
  ipcMain.handle("dictation-context-begin", (_event, options) => {
    const screenshots =
      options && options.screenshots && typeof options.screenshots === "object"
        ? {
            scope: options.screenshots.scope,
            includePrevious: !!options.screenshots.includePrevious,
            maxEdge: options.screenshots.maxEdge,
          }
        : null;
    return context.begin({ screenshots });
  });
  ipcMain.handle("dictation-context-end", (_event, id) => {
    if (Number.isInteger(id)) context.end(id);
  });
  ipcMain.handle("dictation-context-take", (_event, id, options = {}) => {
    if (!Number.isInteger(id)) return null;
    return context.take(id, {
      switchMinutes: Number(options.switchMinutes) || 5,
      switchCount: Number.isInteger(options.switchCount) ? options.switchCount : 6,
      waitMs: Number.isFinite(options.waitMs) ? options.waitMs : 3000,
    });
  });
  ipcMain.handle("dictation-context-discard", (_event, id) => {
    if (Number.isInteger(id)) context.discard(id);
  });
}

module.exports = { DictationContext, registerDictationContextIpc };
