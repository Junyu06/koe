const assert = require("node:assert/strict");
const test = require("node:test");
const { installBrowserGlobals } = require("../lib/rendererTestHarness");

// Every signed-out "sign in" entry point used to reset onboarding progress (#2128), and
// re-walking the wizard rewrote the provider setup the user had configured. Signing in now
// only drops the guest flag, which is what sends AppRouter to the reauthentication screen
// instead of the wizard.

const PROMPTED_AT_KEY = "signInPromptedAt";
const GUEST_ON_OWN_SETUP = {
  onboardingCompleted: "true",
  authenticationSkipped: "true",
  skipAuth: "true",
  transcriptionMode: "local",
  useLocalWhisper: "true",
  cloudTranscriptionMode: "byok",
  cloudTranscriptionProvider: "groq",
  cloudTranscriptionModel: "whisper-large-v3-turbo",
  remoteTranscriptionUrl: "http://192.168.1.4:8000/v1",
  whisperModel: "base",
};

async function signIn(t, settings = {}) {
  let reloads = 0;
  const { storage } = installBrowserGlobals(t, {
    initialStorage: { ...GUEST_ON_OWN_SETUP, ...settings },
    window: {
      location: {
        reload() {
          reloads += 1;
        },
      },
    },
  });
  const { requestSignIn } = await import("../../src/utils/requestSignIn.ts");
  requestSignIn();
  return { storage, reloads: () => reloads };
}

test("signing in switches nothing the user configured", async (t) => {
  const { storage } = await signIn(t);

  // A post-sign-in cloud switch is what overrode Local for #2086.
  assert.equal(storage.getItem("transcriptionMode"), "local");
  assert.equal(storage.getItem("useLocalWhisper"), "true");
  assert.equal(storage.getItem("cloudTranscriptionMode"), "byok");
  assert.equal(storage.getItem("cloudTranscriptionProvider"), "groq");
  assert.equal(storage.getItem("cloudTranscriptionModel"), "whisper-large-v3-turbo");
  assert.equal(storage.getItem("remoteTranscriptionUrl"), "http://192.168.1.4:8000/v1");
  assert.equal(storage.getItem("whisperModel"), "base");
  assert.equal(storage.getItem("pendingCloudMigration"), null);
});
