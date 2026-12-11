const test = require("node:test");
const assert = require("node:assert/strict");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");

const RAW = "我的目录在 private template client 501 那里面";
const CLEAN = "我的目录在 /private/tmp/claude-501 那里面。";
const CONTEXT = {
  block: { target: { app: "Chat", title: "" }, screenshots: ["Screen when dictation started"] },
  images: [{ mediaType: "image/jpeg", data: "AAAA", label: "Screen when dictation started" }],
};

async function setup(t) {
  installBrowserGlobals(t, { window: { dispatchEvent() {} } });
  const vite = await createRendererServer(t, {
    cachePrefix: "koe-audio-screenshot-fallback-",
    mockModules: {
      "/utils/logger":
        "export default { debug() {}, info() {}, warn() {}, error() {}, logReasoning() {} };",
      "/services/dictationContext": `
        export const beginDictationContext = () => {};
        export const endDictationContext = () => {};
        export const noteDictationOutput = () => {};
        export const consumeDictationContext = async () => globalThis.__koeContext ?? null;
      `,
    },
  });
  const module = await vite.ssrLoadModule("/helpers/audioManager.js");
  const service = (await vite.ssrLoadModule("/services/ReasoningService.ts")).default;
  t.after(() => service.destroy());
  t.after(() => delete globalThis.__koeContext);
  const manager = Object.create(module.default.prototype);
  return { module, service, manager };
}

const cleanupConfig = { inferenceScope: "dictationCleanup" };

test("output far longer than the transcript is redone without screenshots", async (t) => {
  const { service, manager } = await setup(t);
  globalThis.__koeContext = CONTEXT;
  const calls = [];
  t.mock.method(service, "processText", async (_text, _model, _agent, config) => {
    calls.push(config);
    return config.screenContext
      ? `${CLEAN}\n\nWait — let me reconsider the screen. ${"reasoning ".repeat(40)}\n\n${CLEAN}`
      : CLEAN;
  });

  const result = await manager.processWithReasoningModel(
    RAW,
    "claude-haiku-5-5",
    "Koe",
    cleanupConfig
  );

  assert.equal(result, CLEAN);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].screenContext.length, 1);
  assert.deepEqual(calls[0].dictationContext.screenshots, ["Screen when dictation started"]);
  assert.equal(calls[1].screenContext, undefined);
  assert.equal(calls[1].dictationContext.screenshots, undefined);
});

test("a route that refuses the images still cleans the text", async (t) => {
  const { service, manager } = await setup(t);
  globalThis.__koeContext = CONTEXT;
  const calls = [];
  t.mock.method(service, "processText", async (_text, _model, _agent, config) => {
    calls.push(config);
    if (config.screenContext) throw new Error("image input is not supported");
    return CLEAN;
  });

  const result = await manager.processWithReasoningModel(RAW, "qwen-vl", "Koe", cleanupConfig);
  assert.equal(result, CLEAN);
  assert.equal(calls.length, 2);
});

test("a normal cleanup with screenshots is sent once", async (t) => {
  const { module, service, manager } = await setup(t);
  globalThis.__koeContext = CONTEXT;
  const calls = [];
  t.mock.method(service, "processText", async (_text, _model, _agent, config) => {
    calls.push(config);
    return CLEAN;
  });

  assert.equal(
    await manager.processWithReasoningModel(RAW, "claude-haiku-5-5", "Koe", cleanupConfig),
    CLEAN
  );
  assert.equal(calls.length, 1);
  assert.equal(module.outgrewTranscript(RAW, CLEAN), false);
  assert.equal(module.outgrewTranscript("短", "短".repeat(200)), false);
  assert.equal(module.outgrewTranscript("短", "短".repeat(400)), true);
});
