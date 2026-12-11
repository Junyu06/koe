const test = require("node:test");
const assert = require("node:assert/strict");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");

const enTranslations = require("../../src/locales/en/translation.json");

const REASONING_RESTRICTED = enTranslations.common.policyAiProcessingRestricted;

const SCOPES = [
  "dictationCleanup",
  "dictationAgent",
  "noteFormatting",
  "chatIntelligence",
  "dictationTranslation",
];

const SCOPE_SETTINGS = [
  ["dictationCleanup", "cleanup"],
  ["dictationAgent", "dictationAgent"],
  ["noteFormatting", "noteFormatting"],
  ["chatIntelligence", "chatAgent"],
  ["dictationTranslation", "translation"],
];

const MANAGED_MODEL = "anthropic.claude-sonnet-4-20250514-v1:0";

function managedBedrockConfig() {
  return {
    workspaceId: "workspace-a",
    version: 1,
    generation: 1,
    identity: {
      issuer: "https://api.example.com/enterprise-identity",
      jwksUri: "https://api.example.com/enterprise-identity/jwks.json",
      subject: "workspace:workspace-a",
      audiences: { bedrock: "sts.amazonaws.com", azure: "api://AzureADTokenExchange" },
    },
    providers: [
      {
        provider: "bedrock",
        mode: "managed_required",
        allowManualSetup: false,
        config: {
          roleArn: "arn:aws:iam::123456789012:role/OpenWhispr",
          region: "us-east-1",
          allowedModels: [MANAGED_MODEL],
          scopeDefaults: Object.fromEntries(SCOPES.map((scope) => [scope, MANAGED_MODEL])),
        },
        version: 1,
        updatedAt: "2026-08-10T00:00:00.000Z",
      },
    ],
  };
}

function buildPolicy({ llmModes, llmEnterpriseProviders = [] }) {
  return {
    version: 1,
    transcription: { allowedModes: [], allowedByokProviders: [] },
    llm: {
      allowedModes: llmModes,
      allowedByokProviders: [],
      allowedEnterpriseProviders: llmEnterpriseProviders,
    },
    features: { agentEnabled: true, webSearchEnabled: false },
    sharing: { externalLinkSharing: "disabled" },
    dataRetention: {
      audioRetentionMaxDays: null,
      localHistoryMode: "user_choice",
      cloudBackupAllowed: false,
    },
    minAppVersion: null,
  };
}

test("enterprise chat cancellation never starts an aborted request and releases the active stream", async (t) => {
  let subscribed = 0;
  const started = t.mock.fn(() => new Promise(() => {}));
  const cancel = t.mock.fn(async () => {});
  installBrowserGlobals(t, {
    window: {
      electronAPI: {
        enterpriseStreamStart: started,
        enterpriseStreamCancel: cancel,
        onEnterpriseStreamPart: () => {
          subscribed++;
          return () => {
            subscribed--;
          };
        },
      },
    },
  });
  const vite = await createRendererServer(t, { cachePrefix: "managed-stream-cancel-" });
  const { createEnterpriseChatModel } = await vite.ssrLoadModule(
    "/services/ai/enterpriseChatModel.ts"
  );
  const model = createEnterpriseChatModel("bedrock", "fixture");
  await assert.rejects(model.doStream({ prompt: [], abortSignal: AbortSignal.abort() }), {
    name: "AbortError",
  });
  assert.equal(subscribed, 0);
  assert.equal(started.mock.callCount(), 0);
  const controller = new AbortController();
  const { stream } = await model.doStream({ prompt: [], abortSignal: controller.signal });
  const pending = stream.getReader().read();
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(subscribed, 0);
  assert.equal(cancel.mock.callCount(), 1);
  assert.equal(cancel.mock.calls[0].arguments[0], started.mock.calls[0].arguments[0].streamId);
});
