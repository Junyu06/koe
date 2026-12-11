// Context gathered for one dictation: what was on screen when it started and
// which apps and windows the user went through just before. Cleanup reads it
// so it can spell names, files and terms the speaker means.
//
// Screenshots are taken when the renderer starts a recording (`begin`) and are
// handed over once (`take`). Window titles and screenshots are private: they
// stay in memory and are dropped after one take or after STALE_MS. Only with
// debug logging on are they written next to the debug log, so a dictation can
// be checked against what was captured.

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
    debugDir = defaultDebugDir,
  } = {}) {
    this.now = now;
    this.capture = capture;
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
      ? this._captureImages(screenshots, current, previous)
          .then((images) => {
            debugLogger.debug("Dictation screenshots captured", {
              id,
              scope: screenshots.scope,
              labels: images.map((image) => image.label),
              captureMs: this.now() - startedAt,
            });
            return images;
          })
          .catch((error) => {
            debugLogger.debug("Dictation screenshots failed", { error: error?.message });
            return [];
          })
      : Promise.resolve([]);
    this.pending.set(id, { startedAt, current, previous, imagesPromise });
    return id;
  }

  /**
   * Hands over what `begin` collected: the windows, recent switches and the
   * screenshots (waiting for them at most `waitMs`). Each id is taken once.
   */
  async take(id, { switchMinutes = 5, switchCount = 6, waitMs = 3000 } = {}) {
    const entry = this.pending.get(id);
    if (!entry) return null;
    this.pending.delete(id);
    const images = await Promise.race([
      entry.imagesPromise,
      new Promise((resolve) => setTimeout(() => resolve([]), Math.max(0, waitMs))),
    ]);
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
      previous: describeWindow(entry.previous),
      switches,
      images,
    };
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

  async _captureImages(options, current, previous) {
    const scope = SCOPES.has(options.scope) ? options.scope : "window";
    const maxEdge = clampEdge(options.maxEdge);
    const items = [];
    if (scope === "window" && current?.windowId > 0) {
      items.push({ kind: "window", windowId: current.windowId, label: "current" });
    } else if (scope === "all") {
      items.push({ kind: "display", which: "all", label: "screen" });
    } else {
      items.push({ kind: "display", which: "cursor", label: "screen" });
    }
    if (options.includePrevious && previous?.windowId > 0) {
      items.push({ kind: "window", windowId: previous.windowId, label: "previous" });
    }

    const result = await this.capture({ items, maxEdge, quality: 0.7 }, { timeoutMs: 6000 });
    if (result === null) {
      // No ScreenCaptureKit helper (not macOS, or not built): Electron's own
      // capture of the display under the cursor.
      const shot = await screenContextCapture.captureActiveDisplay();
      return shot ? [{ label: "screen", mediaType: shot.mediaType, data: shot.data }] : [];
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
