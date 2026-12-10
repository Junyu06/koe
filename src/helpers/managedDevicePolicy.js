// This build has no device management (MDM / managed preferences): the device
// policy is always absent. The same API as upstream's reader is kept so the
// callers that read it (main.js, IPC handlers) need no changes.

const { registryData } = require("../models/registryData.js");

const MODES = ["openwhispr", "providers", "local", "self-hosted", "enterprise"];

// The shape an unrestricted device policy takes, kept for the policy fixtures
// and callers that build a policy to compare against.
function defaultDevicePolicy() {
  return {
    version: 1,
    transcription: {
      allowedModes: [...MODES],
      allowedByokProviders: [
        ...registryData.transcriptionProviders.map((provider) => provider.id),
        "custom",
      ],
      allowedEnterpriseProviders: ["azure", "openai-compatible"],
    },
    llm: {
      allowedModes: [...MODES],
      allowedByokProviders: [
        ...registryData.cloudProviders.map((provider) => provider.id),
        "assemblyai",
        "openrouter",
        "custom",
      ],
      allowedEnterpriseProviders: ["bedrock", "azure", "vertex", "anthropic"],
    },
    features: {
      agentEnabled: true,
      webSearchEnabled: true,
      screenContextEnabled: true,
      connectorsEnabled: true,
      meetingRecordingEnabled: true,
      audioUploadEnabled: true,
    },
    sharing: { externalLinkSharing: "allowed" },
    dataRetention: {
      audioRetentionMaxDays: null,
      localHistoryMode: "user_choice",
      cloudBackupAllowed: true,
    },
    requiredLocalModels: [],
    minAppVersion: null,
    updates: { mode: "user_choice" },
  };
}

const ABSENT_SNAPSHOT = Object.freeze({
  status: "absent",
  managed: false,
  policy: null,
  requireSignIn: false,
  localOnly: false,
  revision: 1,
});

function createManagedDevicePolicy() {
  return {
    getSnapshot: () => ABSENT_SNAPSHOT,
    refresh: async () => ABSENT_SNAPSHOT,
    refreshOnFocus() {},
    subscribe() {
      return () => {};
    },
    start: async () => ABSENT_SNAPSHOT,
    stop() {},
  };
}

module.exports = { createManagedDevicePolicy, defaultDevicePolicy };
