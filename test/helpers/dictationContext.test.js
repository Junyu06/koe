const test = require("node:test");
const assert = require("node:assert/strict");

const { DictationContext } = require("../../src/helpers/dictationContext");

const front = (app, title, pid, windowId) => ({ app, bundleId: "", title, pid, windowId });

function makeContext() {
  let now = 0;
  const calls = [];
  const context = new DictationContext({
    now: () => now,
    capture: async (request) => {
      calls.push(request);
      return {
        images: request.items.map((item) => ({
          label: item.label,
          kind: item.kind,
          jpegBase64: `img-${item.label}`,
          width: 10,
          height: 10,
        })),
        errors: [],
      };
    },
  });
  return { context, calls, setNow: (t) => (now = t) };
}

test("captures the focused window and the previous one", async () => {
  const { context, calls, setNow } = makeContext();
  context.noteFocus(front("Telegram", "Mira", 1, 11));
  setNow(10_000);
  context.noteFocus(front("ChatGPT", "New chat", 2, 22));
  setNow(20_000);

  const id = context.begin({
    screenshots: { scope: "window", includePrevious: true, maxEdge: 1000 },
  });
  const snapshot = await context.take(id);

  assert.deepEqual(
    calls[0].items.map((i) => [i.kind, i.windowId, i.label]),
    [
      ["window", 22, "current"],
      ["window", 11, "previous"],
    ]
  );
  assert.equal(calls[0].maxEdge, 1000);
  assert.equal(snapshot.current.app, "ChatGPT");
  assert.equal(snapshot.previous.app, "Telegram");
  assert.deepEqual(
    snapshot.images.map((i) => [i.label, i.data]),
    [
      ["current", "img-current"],
      ["previous", "img-previous"],
    ]
  );
  assert.deepEqual(
    snapshot.switches.map((s) => [s.app, s.agoMs]),
    [
      ["Telegram", 20_000],
      ["ChatGPT", 10_000],
    ]
  );
});

test("each dictation is taken once and needs no screenshots", async () => {
  const { context, calls } = makeContext();
  context.noteFocus(front("Notes", "List", 3, 33));
  const id = context.begin({ screenshots: null });
  const snapshot = await context.take(id);
  assert.equal(calls.length, 0);
  assert.deepEqual(snapshot.images, []);
  assert.equal(await context.take(id), null);
});

test("display scopes and clamped sizes", async () => {
  const { context, calls } = makeContext();
  await context.take(context.begin({ screenshots: { scope: "all", maxEdge: 99999 } }));
  await context.take(context.begin({ screenshots: { scope: "bogus", maxEdge: 10 } }));
  assert.deepEqual(calls[0].items, [{ kind: "display", which: "all", label: "screen" }]);
  assert.equal(calls[0].maxEdge, 2048);
  assert.deepEqual(calls[1].items, [{ kind: "display", which: "cursor", label: "screen" }]);
  assert.equal(calls[1].maxEdge, 512);
});

test("a slow capture does not hold up take past waitMs", async () => {
  const context = new DictationContext({ capture: () => new Promise(() => {}) });
  context.noteFocus(front("Mail", "Inbox", 4, 44));
  const id = context.begin({ screenshots: { scope: "window" } });
  const snapshot = await context.take(id, { waitMs: 20 });
  assert.deepEqual(snapshot.images, []);
  assert.equal(snapshot.current.app, "Mail");
});

test("debug logging keeps each screenshot on disk; otherwise nothing is written", async (t) => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const debugLogger = require("../../src/helpers/debugLogger");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "koe-screen-context-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const run = async () => {
    const context = new DictationContext({
      capture: async (request) => ({
        images: request.items.map((item) => ({
          label: item.label,
          jpegBase64: Buffer.from(`jpeg-${item.label}`).toString("base64"),
        })),
        errors: [],
      }),
      debugDir: () => dir,
    });
    context.noteFocus(front("Notes", "Draft", 1, 11));
    const id = context.begin({ screenshots: { scope: "window", includePrevious: false } });
    await context.take(id);
  };

  t.mock.method(debugLogger, "isDebugEnabled", () => false);
  await run();
  assert.deepEqual(fs.readdirSync(dir), []);

  debugLogger.isDebugEnabled.mock.mockImplementation(() => true);
  await run();
  const files = fs.readdirSync(dir);
  assert.equal(files.length, 1);
  assert.match(files[0], /-current\.jpg$/);
  assert.equal(fs.readFileSync(path.join(dir, files[0]), "utf8"), "jpeg-current");
});
