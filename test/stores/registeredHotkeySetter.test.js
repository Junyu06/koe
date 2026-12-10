const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");

async function loadStore(t, electronAPI) {
  installBrowserGlobals(t, {
    initialStorage: { voiceAgentKey: "F9", translationKey: "F10" },
    window: { electronAPI },
  });
  const vite = await createRendererServer(t, {
    cachePrefix: "openwhispr-registered-hotkey-setter-test-",
    resolveAlias: { "@": path.resolve(__dirname, "../../src") },
  });
  return vite.ssrLoadModule("/stores/settingsStore.ts");
}

// Settings shows main's reason for a refused Translation hotkey (e.g. a
// missing Windows key listener), not a generic retry.
test("a refused translation hotkey reports main's reason and keeps the old key", async (t) => {
  const reason = '"Control+Super" needs the Windows key listener.';
  const { useSettingsStore } = await loadStore(t, {
    updateTranslationHotkey: async () => ({ success: false, message: reason }),
  });
  const store = useSettingsStore.getState();

  assert.deepEqual(await store.setTranslationKey("Control+Super"), {
    success: false,
    message: reason,
  });
  assert.equal(useSettingsStore.getState().translationKey, "F10");
});

// Main no longer registers the assistant hotkey, so it is only saved.
test("an assistant hotkey is saved without registration", async (t) => {
  const { useSettingsStore } = await loadStore(t, {});

  assert.deepEqual(await useSettingsStore.getState().setVoiceAgentKey("Alt+Space"), {
    success: true,
  });
  assert.equal(useSettingsStore.getState().voiceAgentKey, "Alt+Space");
  assert.equal(globalThis.localStorage.getItem("voiceAgentKey"), "Alt+Space");
});
