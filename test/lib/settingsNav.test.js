const assert = require("node:assert/strict");
const test = require("node:test");

const load = () => import("../../src/lib/settingsNav.ts");



test("a meeting's refusal opens Speech-to-Text on its Note Recording tab", async () => {
  const nav = await load();
  const { isProviderSettingsTarget } = await import("../../src/helpers/providerHttpErrors.js");

  assert.equal(isProviderSettingsTarget("noteRecording"), true);
  assert.equal(nav.SECTION_ALIASES.noteRecording, "speechToText");
  assert.equal(nav.LEGACY_SUB_TAB.noteRecording, "noteRecording");
});

const BILLING_WORKSPACE_ID = "3f2b8c1e-9a4d-4e6f-8b1a-2c3d4e5f6a7b";
