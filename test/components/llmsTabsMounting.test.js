const test = require("node:test");
const assert = require("node:assert/strict");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");

test("requested LLM tabs and policy fallbacks persist through navigation actions", async (t) => {
  installBrowserGlobals(t);
  const vite = await createRendererServer(t, {
    cachePrefix: "openwhispr-llm-tabs-test-",
  });
  const { createSettingsNavigationStore } = await vite.ssrLoadModule(
    "/stores/settingsNavigationStore.ts"
  );
  const navigation = createSettingsNavigationStore("meetings");
  const actions = navigation.getState();
  actions.selectLlmTab("dictationAgent");
  actions.openSettings("meetings");
  assert.equal(
    navigation.getState().llmTab,
    "noteFormatting",
    "a repeated route restores its selected tab"
  );
});
