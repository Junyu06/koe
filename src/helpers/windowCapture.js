const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { resolveBundledBinary } = require("./binaryResolver");

// Screenshots of windows (whole, even when covered) and displays through the
// bundled macos-window-capture helper (ScreenCaptureKit, macOS 14+, needs
// Screen Recording permission).
//
// captureImages({ items, maxEdge, quality, excludePid }) resolves to
//   { images: [{ label, kind, jpegBase64, width, height, windowId?, displayId? }],
//     errors: [{ label?, kind?, error, code? }] }
// or null on non-macOS or when the helper is not built. It never rejects.
//
// items: [{ kind: "window", windowId, label }
//         | { kind: "display", which: "cursor" | "all", displayId?, label }]

const BINARY_NAME = "macos-window-capture";
const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_MAX_EDGE = 1568;
const DEFAULT_QUALITY = 0.7;
const MAX_STDOUT_CHARS = 1024 * 1024;

let binaryPath;
function helperBinary() {
  if (binaryPath === undefined) {
    binaryPath =
      process.platform === "darwin" ? resolveBundledBinary(BINARY_NAME, "window-capture") : null;
  }
  return binaryPath;
}

function isWindowCaptureAvailable() {
  return helperBinary() !== null;
}

function runHelper(binary, request, timeoutMs) {
  return new Promise((resolve) => {
    let stdout = "";
    let settled = false;
    let timer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };

    let child;
    try {
      child = spawn(binary, [], { stdio: ["pipe", "pipe", "ignore"] });
    } catch (error) {
      finish({ error: error.message, code: "spawn" });
      return;
    }

    timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // already gone
      }
      finish({ error: `Window capture timed out after ${timeoutMs}ms`, code: "timeout" });
    }, timeoutMs);

    child.once("error", (error) => finish({ error: error.message, code: "spawn" }));
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      if (stdout.length < MAX_STDOUT_CHARS) stdout += chunk;
    });
    child.once("close", () => {
      try {
        finish({ result: JSON.parse(stdout.trim()) });
      } catch {
        finish({ error: "Window capture returned no readable result", code: "bad-output" });
      }
    });

    child.stdin.on("error", () => {
      // The helper exiting early (e.g. unsupported OS) closes the pipe; its
      // stdout result still arrives through "close".
    });
    child.stdin.end(JSON.stringify(request));
  });
}

// Reads a JPEG the helper wrote, but only from inside our own temp dir.
function readImage(filePath, dir) {
  const resolved = path.resolve(filePath);
  if (path.dirname(resolved) !== dir) {
    throw new Error("Helper wrote outside its directory");
  }
  return fs.readFileSync(resolved).toString("base64");
}

async function captureImages(
  {
    items = [],
    maxEdge = DEFAULT_MAX_EDGE,
    quality = DEFAULT_QUALITY,
    excludePid = process.pid,
  } = {},
  { timeoutMs = DEFAULT_TIMEOUT_MS } = {}
) {
  const binary = helperBinary();
  if (!binary) return null;

  const images = [];
  const errors = [];
  if (!Array.isArray(items) || items.length === 0) {
    return { images, errors };
  }

  let dir;
  try {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "openwhispr-capture-")));
  } catch (error) {
    errors.push({ error: error.message, code: "tempdir" });
    return { images, errors };
  }

  try {
    const { result, error, code } = await runHelper(
      binary,
      { items, maxEdge, quality, dir, excludePid },
      timeoutMs
    );
    if (error) {
      errors.push({ error, code });
    } else if (!result || result.ok !== true || !Array.isArray(result.images)) {
      errors.push({
        error: (result && result.error) || "Window capture failed",
        code: (result && result.code) || "failed",
      });
    } else {
      for (const item of result.images) {
        const base = { label: item.label ?? "", kind: item.kind ?? "" };
        if (item.error || !item.path) {
          errors.push({
            ...base,
            error: item.error || "No image",
            ...(item.code && { code: item.code }),
          });
          continue;
        }
        try {
          images.push({
            ...base,
            jpegBase64: readImage(item.path, dir),
            width: item.width,
            height: item.height,
            ...(item.windowId !== undefined && { windowId: item.windowId }),
            ...(item.displayId !== undefined && { displayId: item.displayId }),
          });
        } catch (readError) {
          errors.push({ ...base, error: readError.message, code: "read" });
        }
      }
    }
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // best-effort cleanup of the temp dir
    }
  }

  return { images, errors };
}

module.exports = { captureImages, isWindowCaptureAvailable };
