const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");

async function load(t, storage, electronAPI) {
  installBrowserGlobals(t, { initialStorage: storage, window: { electronAPI } });
  const vite = await createRendererServer(t, {
    cachePrefix: "koe-dictation-screenshots-test-",
    resolveAlias: { "@": path.resolve(__dirname, "../../src") },
  });
  await vite.ssrLoadModule("/models/ModelRegistry.ts");
  await vite.ssrLoadModule("/stores/settingsStore.ts");
  return vite.ssrLoadModule("/services/dictationContext.ts");
}

const cleanupOn = (provider, model, { screen = "true" } = {}) => ({
  _llmScopeKeysMigrated: "1",
  useCleanupModel: "true",
  cleanupMode: "providers",
  cleanupProvider: provider,
  cleanupModel: model,
  ...(screen === null ? {} : { dictationContextScreenEnabled: screen }),
  dictationContextScreenScope: "cursor",
});

function fakeApi(snapshot) {
  const calls = { begin: [], end: [], take: [] };
  return {
    calls,
    api: {
      dictationContextBegin: async (options) => {
        calls.begin.push(options);
        return 7;
      },
      dictationContextEnd: async (id) => {
        calls.end.push(id);
      },
      dictationContextTake: async (id, options) => {
        calls.take.push([id, options]);
        return snapshot;
      },
      dictationContextDiscard: async () => {},
    },
  };
}

const win = (app, title, windowId) => ({ app, title, windowId, pid: windowId });

test("start, end and previous screenshots reach cleanup labeled, with the windows named", async (t) => {
  const { calls, api } = fakeApi({
    startedAt: 0,
    current: win("Chat", "Mira", 11),
    end: win("Mail", "Inbox", 22),
    previous: win("Notes", "Plan", 33),
    switches: [],
    images: [
      { label: "start", mediaType: "image/jpeg", data: "S" },
      { label: "end", mediaType: "image/jpeg", data: "E" },
      { label: "previous", mediaType: "image/jpeg", data: "P" },
    ],
  });
  const context = await load(t, cleanupOn("anthropic", "claude-haiku-5-5"), api);

  context.beginDictationContext();
  context.endDictationContext();
  context.endDictationContext();
  const consumed = await context.consumeDictationContext();

  assert.equal(calls.begin[0].screenshots.scope, "cursor");
  assert.deepEqual(calls.end, [7]);
  assert.equal(calls.take[0][0], 7);
  assert.deepEqual(
    consumed.images.map((image) => [image.label, image.data]),
    [
      ["Screen when dictation started", "S"],
      ["Screen when dictation ended", "E"],
      ["Previously focused window", "P"],
    ]
  );
  assert.deepEqual(consumed.block.screenshots, [
    "Screen when dictation started",
    "Screen when dictation ended",
    "Previously focused window",
  ]);
  assert.deepEqual(consumed.block.previousWindow, { app: "Notes", title: "Plan" });
  assert.deepEqual(consumed.block.endWindow, { app: "Mail", title: "Inbox" });
  assert.equal(await context.consumeDictationContext(), null);
});

test("a new install takes no screenshots until Screen Content is turned on, but keeps Recent Activity", async (t) => {
  const { calls, api } = fakeApi({
    startedAt: 0,
    current: win("Chat", "Mira", 11),
    previous: win("Notes", "Plan", 33),
    switches: [{ ...win("Notes", "Plan", 33), agoMs: 5000 }],
    images: [],
  });
  const context = await load(t, cleanupOn("anthropic", "claude-haiku-5-5", { screen: null }), api);

  context.beginDictationContext();
  const consumed = await context.consumeDictationContext();
  assert.equal(calls.begin[0].screenshots, null);
  assert.deepEqual(consumed.images, []);
  assert.equal(consumed.block.screenshots, undefined);
  assert.deepEqual(
    consumed.block.switches.map((sw) => sw.app),
    ["Notes"]
  );
});

test("a cleanup model that cannot read images gets no screenshots taken", async (t) => {
  const { calls, api } = fakeApi({
    startedAt: 0,
    current: win("Chat", "Mira", 11),
    previous: null,
    switches: [],
    images: [],
  });
  const context = await load(t, cleanupOn("groq", "openai/gpt-oss-20b"), api);

  assert.equal(context.cleanupReadsImages(), false);
  context.beginDictationContext();
  const consumed = await context.consumeDictationContext();
  assert.equal(calls.begin[0].screenshots, null);
  assert.deepEqual(consumed.images, []);
  assert.equal(consumed.block.screenshots, undefined);
});
