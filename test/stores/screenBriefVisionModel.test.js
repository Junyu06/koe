const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");

async function loadStore(t, initialStorage, cachePrefix) {
  installBrowserGlobals(t, { initialStorage });
  const vite = await createRendererServer(t, {
    cachePrefix,
    resolveAlias: { "@": path.resolve(__dirname, "../../src") },
  });
  await vite.ssrLoadModule("/models/ModelRegistry.ts");
  return vite.ssrLoadModule("/stores/settingsStore.ts");
}

const localCleanup = {
  _llmScopeKeysMigrated: "1",
  cleanupMode: "local",
  cleanupProvider: "qwen",
  cleanupModel: "qwen3-4b",
};

test("with no vision model chosen the screen brief runs on the cleanup route", async (t) => {
  const store = await loadStore(
    t,
    { ...localCleanup, dictationCleanupVisionProvider: "gemini" },
    "openwhispr-screen-brief-inherit-test-"
  );
  const state = store.useSettingsStore.getState();
  const brief = store.selectScreenBriefLLMConfig(state);
  assert.deepEqual(brief, store.selectResolvedLLMConfig(state, "dictationCleanup"));
  assert.equal(brief.mode, "local");
});

test("a switched-on vision model with its own pick runs the brief on that provider", async (t) => {
  const store = await loadStore(
    t,
    {
      ...localCleanup,
      useDictationCleanupVisionModel: "true",
      dictationCleanupVisionProvider: "gemini",
      dictationCleanupVisionModel: "gemini-3-flash-preview",
    },
    "openwhispr-screen-brief-override-test-"
  );
  const brief = store.selectScreenBriefLLMConfig(store.useSettingsStore.getState());
  assert.equal(brief.scope, "dictationCleanupVision");
  assert.equal(brief.mode, "providers");
  assert.equal(brief.provider, "gemini");
  assert.equal(brief.model, "gemini-3-flash-preview");
});

test("switched on without a model, the brief keeps the cleanup route", async (t) => {
  const store = await loadStore(
    t,
    { ...localCleanup, useDictationCleanupVisionModel: "true" },
    "openwhispr-screen-brief-unpicked-test-"
  );
  const brief = store.selectScreenBriefLLMConfig(store.useSettingsStore.getState());
  assert.equal(brief.scope, "dictationCleanup");
});

test("a self-hosted vision server runs the brief there, even with no model named", async (t) => {
  const store = await loadStore(
    t,
    {
      ...localCleanup,
      useDictationCleanupVisionModel: "true",
      dictationCleanupVisionMode: "self-hosted",
      dictationCleanupVisionRemoteUrl: "http://192.168.1.20:8080/v1",
    },
    "openwhispr-screen-brief-self-hosted-test-"
  );
  const brief = store.selectScreenBriefLLMConfig(store.useSettingsStore.getState());
  assert.equal(brief.scope, "dictationCleanupVision");
  assert.equal(brief.mode, "self-hosted");
  assert.equal(brief.remoteUrl, "http://192.168.1.20:8080/v1");
});
