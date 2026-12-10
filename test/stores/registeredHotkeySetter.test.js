const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");

async function loadStore(t, electronAPI) {
  installBrowserGlobals(t, {
    initialStorage: { voiceAgentKey: "F9" },
    window: { electronAPI },
  });
  const vite = await createRendererServer(t, {
    cachePrefix: "openwhispr-registered-hotkey-setter-test-",
    resolveAlias: { "@": path.resolve(__dirname, "../../src") },
  });
  return vite.ssrLoadModule("/stores/settingsStore.ts");
}

// Main no longer registers the assistant hotkey, so it is only saved.
test("an assistant hotkey is saved without registration", async (t) => {
  const { useSettingsStore } = await loadStore(t, {});

  assert.deepEqual(await useSettingsStore.getState().setVoiceAgentKey("Alt+Space"), {
    success: true,
  });
  assert.equal(useSettingsStore.getState().voiceAgentKey, "Alt+Space");
  assert.equal(globalThis.localStorage.getItem("voiceAgentKey"), "Alt+Space");
});
