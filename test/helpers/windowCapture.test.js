const test = require("node:test");
const { afterEach } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const fs = require("node:fs");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const childProcess = require("node:child_process");

const modulePath = require.resolve("../../src/helpers/windowCapture");
const originalLoad = Module._load;
const originalPlatform = process.platform;

function setPlatform(platform) {
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
}

// The fake helper gets the request on stdin and answers with `respond(request)`
// on stdout, the way the Swift binary does.
function load({ platform = "darwin", binary = "/bin/macos-window-capture", respond } = {}) {
  delete require.cache[modulePath];
  setPlatform(platform);
  const requests = [];

  Module._load = function loadWithMocks(request, parent, isMain) {
    if (request === "./binaryResolver") {
      return { resolveBundledBinary: () => binary };
    }
    if (request === "child_process") {
      return {
        ...childProcess,
        spawn: () => {
          const child = new EventEmitter();
          child.stdout = Object.assign(new EventEmitter(), { setEncoding() {} });
          child.stdin = Object.assign(new EventEmitter(), {
            end(data) {
              const parsed = JSON.parse(data);
              requests.push(parsed);
              setImmediate(() => {
                const output = respond ? respond(parsed) : undefined;
                if (output !== undefined) {
                  child.stdout.emit("data", output);
                  child.emit("close", 0);
                }
              });
            },
          });
          child.kill = () => {};
          return child;
        },
      };
    }
    return originalLoad(request, parent, isMain);
  };

  try {
    return { windowCapture: require(modulePath), requests };
  } finally {
    Module._load = originalLoad;
  }
}

afterEach(() => {
  Module._load = originalLoad;
  setPlatform(originalPlatform);
});

test("returns null off macOS", async () => {
  const { windowCapture } = load({ platform: "linux" });
  assert.equal(await windowCapture.captureImages({ items: [{ kind: "display" }] }), null);
  assert.equal(windowCapture.isWindowCaptureAvailable(), false);
});

test("returns null when the helper binary is missing", async () => {
  const { windowCapture } = load({ binary: null });
  assert.equal(await windowCapture.captureImages({ items: [{ kind: "display" }] }), null);
});

test("reads the JPEGs as base64, reports per-item errors and removes the temp dir", async () => {
  const { windowCapture, requests } = load({
    respond: (request) => {
      const file = path.join(request.dir, "capture-1.jpg");
      fs.writeFileSync(file, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      return JSON.stringify({
        ok: true,
        images: [
          { label: "prev", kind: "window", windowId: 7, path: file, width: 800, height: 600 },
          { label: "gone", kind: "window", windowId: 8, error: "window 8 is not capturable" },
        ],
      });
    },
  });

  const result = await windowCapture.captureImages({
    items: [
      { kind: "window", windowId: 7, label: "prev" },
      { kind: "window", windowId: 8, label: "gone" },
    ],
    maxEdge: 1024,
    quality: 0.5,
    excludePid: 99,
  });

  assert.deepEqual(result.images, [
    { label: "prev", kind: "window", jpegBase64: "/9j/2Q==", width: 800, height: 600, windowId: 7 },
  ]);
  assert.deepEqual(result.errors, [
    { label: "gone", kind: "window", error: "window 8 is not capturable" },
  ]);
  assert.equal(requests[0].maxEdge, 1024);
  assert.equal(requests[0].quality, 0.5);
  assert.equal(requests[0].excludePid, 99);
  assert.equal(fs.existsSync(requests[0].dir), false);
});

test("a top-level helper failure such as missing permission becomes one error", async () => {
  const { windowCapture, requests } = load({
    respond: () =>
      JSON.stringify({
        ok: false,
        code: "permission",
        error: "Screen Recording permission is not granted",
      }),
  });

  const result = await windowCapture.captureImages({
    items: [{ kind: "display", which: "cursor" }],
  });

  assert.deepEqual(result, {
    images: [],
    errors: [{ error: "Screen Recording permission is not granted", code: "permission" }],
  });
  assert.equal(fs.existsSync(requests[0].dir), false);
});

test("refuses image paths outside its temp dir", async () => {
  const { windowCapture } = load({
    respond: () =>
      JSON.stringify({
        ok: true,
        images: [{ label: "x", kind: "display", path: "/etc/hosts", width: 1, height: 1 }],
      }),
  });

  const result = await windowCapture.captureImages({ items: [{ kind: "display" }] });

  assert.equal(result.images.length, 0);
  assert.equal(result.errors[0].code, "read");
});

test("a helper that never answers times out", async () => {
  const { windowCapture } = load({ respond: () => undefined });

  const result = await windowCapture.captureImages(
    { items: [{ kind: "display" }] },
    { timeoutMs: 20 }
  );

  assert.deepEqual(result.images, []);
  assert.equal(result.errors[0].code, "timeout");
});
