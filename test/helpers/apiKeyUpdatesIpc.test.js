const { createSessionOwners } = require("./harness/sessionOwners");
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { once } = require("node:events");
const { deferred } = require("./harness/deferred");

const bindings = [
  ...BYOK_API_KEYS.map((key) => ({ ...key, channel: `save-${key.base}-key` })),
  ...[
    ["corti-client-id", "cortiClientId", "saveCortiClientId"],
    ["corti-client-secret", "cortiClientSecret", "saveCortiClientSecret"],
    ["custom-transcription-key", "customTranscriptionApiKey", "saveCustomTranscriptionKey"],
    ["cleanup-custom-key", "cleanupCustomApiKey", "saveCleanupCustomKey"],
    ["bedrock-access-key-id", "bedrockAccessKeyId", "saveBedrockAccessKeyId"],
    ["bedrock-secret-access-key", "bedrockSecretAccessKey", "saveBedrockSecretAccessKey"],
    ["bedrock-session-token", "bedrockSessionToken", "saveBedrockSessionToken"],
    ["azure-api-key", "azureApiKey", "saveAzureApiKey"],
    ["vertex-api-key", "vertexApiKey", "saveVertexApiKey"],
  ].map(([channel, storeKey, save]) => ({
    channel: `save-${channel}`,
    storeKey,
    save,
    get: save.replace(/^save/, "get"),
  })),
];
const handlers = new Map();
const sessionOwners = createSessionOwners();
const eventHandlers = new Map();
const keys = new Map();
const notifications = [];
const editor = { id: 1 };
const windows = [1, 2, 3].map((id) => ({
  id,
  isDestroyed: () => id === 3,
  webContents: { id, send: (...args) => notifications.push([id, ...args]) },
}));
const mintToken = async (key) => `token-${key}`;
let fetchToken = mintToken;
let authGeneration = 1;
// The org's current verdict, as the policy manager would answer it: each
// change carries a newer revision, so a lookup answered earlier can't undo it.
const UNMANAGED_POLICY = { success: true, managed: false, accountId: "personal-account" };
let policyRevision = 0;
let workspacePolicy = { ...UNMANAGED_POLICY, authGeneration, revision: policyRevision };
const {
  normalizeDeviceValues,
  defaultDevicePolicy,
} = require("../../src/helpers/managedDevicePolicy");
let deviceSnapshot = normalizeDeviceValues({});
const deviceListeners = new Set();
function setDeviceValues(values) {
  deviceSnapshot = normalizeDeviceValues(values);
  for (const listener of deviceListeners) listener(deviceSnapshot);
}
const environmentManager = Object.fromEntries(
  bindings.flatMap(({ get, save, storeKey }) => [
    [get, () => keys.get(storeKey) || ""],
    [
      save,
      (key) => {
        keys.set(storeKey, key);
        return { success: true };
      },
    ],
  ])
);

// The warm-socket contract the real clients share: a warmup records its options
// only when it opens the socket (one already open or opening wins), cleanup
// forgets both, and connect rides a warm socket when one is there.
class FakeStreaming {
  completedSegments = [];
  warmToken = null;
  warmConnectionOptions = null;
  cachedToken = null;
  isConnected = false;
  rodeWarm = false;
  disconnects = 0;
  adoptMode() {}
  beginConnecting() {}
  setTokenRefreshFn(fn) {
    this.tokenRefreshFn = fn;
  }
  getCachedToken() {
    return this.cachedToken;
  }
  cacheToken(token) {
    this.cachedToken = token;
  }
  hasWarmConnection() {
    return this.warmToken !== null;
  }
  cleanupWarmConnection() {
    this.warmToken = null;
    this.warmConnectionOptions = null;
  }
  cleanupAll() {
    this.cleanupWarmConnection();
  }
  cleanup() {
    this.isConnected = false;
  }
  async warmup(options) {
    if (this.warmToken !== null) return;
    this.warmToken = options.token;
    this.warmConnectionOptions = options;
  }
  async connect({ token, apiKey }) {
    this.rodeWarm = this.warmToken !== null;
    this.token = this.warmToken || token || apiKey;
    this.warmToken = null;
    this.isConnected = true;
  }
  async disconnect() {
    this.disconnects += 1;
    this.isConnected = false;
    this.warmToken = null;
    return { text: "" };
  }
  resetWarmIdleTimer(timeoutMs) {
    this.idleTimerResets = (this.idleTimerResets || 0) + 1;
    this.lastIdleTimeoutMs = timeoutMs;
  }
}
FakeStreaming.normalizeLanguage =
  require("../../src/helpers/openaiRealtimeStreaming").normalizeLanguage;
class FakeOrukeet extends FakeStreaming {}

const modulePath = require.resolve("../../src/helpers/ipcHandlers");
const streamingModules = [
  "./assemblyAiStreaming",
  "./deepgramStreaming",
  "./cortiStreaming",
  "./elevenLabsStreaming",
  "./openaiRealtimeStreaming",
];
const originalLoad = Module._load;
const electron = {
  app: {
    getPath: () => "/tmp",
    getName: () => "test",
    getVersion: () => "0.0.0",
    on() {},
    isPackaged: false,
  },
  ipcMain: {
    handle: (name, fn) =>
      handlers.set(
        name,
        sessionOwners.trusting(name, fn, () => "account")
      ),
    on: (name, fn) => eventHandlers.set(name, fn),
    removeHandler() {},
  },
  BrowserWindow: {
    getAllWindows: () => windows,
    fromWebContents: () => windows[1],
    fromId: (id) => windows.find((win) => win.id === id),
  },
  net: {
    // BYOK mints present the saved key; managed ones present the account session.
    fetch: async (url, init) =>
      sessionOwners.answer(url, init) ?? {
        ok: true,
        json: async () => {
          if (url.endsWith("/api/workspaces")) return { data: [] };
          const token = await fetchToken(init.headers.Authorization);
          return { token, clientSecret: token, clientSecrets: [token, token] };
        },
      },
  },
  shell: {},
  dialog: {},
  screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 0, height: 0 } }) },
  systemPreferences: { getMediaAccessStatus: () => "granted" },
  session: { fromPartition: () => ({}), defaultSession: { webRequest: { onBeforeRequest() {} } } },
};
Module._load = function (request, parent, isMain) {
  if (request === "electron") return electron;
  if (parent?.filename === modulePath) {
    if (streamingModules.includes(request)) return FakeStreaming;
    if (request === "./orukeetStreaming")
      return { OrukeetStreaming: FakeOrukeet, MANAGED_STREAM_OPTIONS: {} };
    if (request === "./geminiLiveStreaming")
      return {
        ...originalLoad.call(this, request, parent, isMain),
        GeminiLiveStreaming: FakeStreaming,
      };
    if (request === "./debugLogger") return new Proxy({}, { get: () => () => {} });
    if (request === "./workspacePolicyManager")
      return {
        ...originalLoad.call(this, request, parent, isMain),
        createWorkspacePolicyManager: () => ({
          getPolicy: async () => workspacePolicy,
          heldPolicy: () => workspacePolicy,
        }),
      };
    if (request === "./tokenStore")
      return {
        get: () => "account",
        getState: () => ({ token: "account", generation: authGeneration }),
        subscribe: () => () => {},
      };
    if (request === "./accountScopeBinding")
      return {
        ...originalLoad.call(this, request, parent, isMain),
        read: () => null,
        resolveActiveAccountScope: ({ generation }) => ({
          accountId: "personal-account",
          authGeneration: generation,
        }),
      };
  }
  return originalLoad.call(this, request, parent, isMain);
};
test.after(() => {
  Module._load = originalLoad;
});

const { i18nMain } = require("../../src/helpers/i18nMain");

function anything() {
  return new Proxy(function () {}, {
    get: (_target, property) => {
      if (property === Symbol.toPrimitive || property === "toString") return () => "";
      if (property === "then") return undefined;
      return anything();
    },
    apply: () => anything(),
  });
}
const target = {
  _remoteProductRetirement: new AbortController(),
  _remoteCalendarsReady: false,
  _remoteCalendarsStarted: false,
  managedDevicePolicy: {
    getSnapshot: () => deviceSnapshot,
    subscribe: (listener) => {
      deviceListeners.add(listener);
      return () => deviceListeners.delete(listener);
    },
  },
  environmentManager,
  assemblyAiStreaming: null,
  deepgramStreaming: null,
  cortiStreaming: null,
  geminiStreaming: null,
  _dictationStreaming: null,
  _dictationConnectPromise: null,
  _dictationIdleTimer: null,
  _enterpriseAudioBinding: null,
  _enterpriseAudioScope: null,
  _enterpriseAudioScopeRevision: 0,
  _mintStoredCortiToken: async () => ({
    token: await fetchToken(environmentManager.getCortiClientSecret()),
    environment: "us",
    tenant: "base",
  }),
};
const handlersThis = new Proxy(target, {
  get: (value, property) => (property in value ? value[property] : anything()),
});
test.beforeEach(() => {
  setDeviceValues({});
  setWorkspacePolicy(UNMANAGED_POLICY);
});

test.before(async () => {
  const IPCHandlers = require(modulePath);
  target._agentStreamRequests = new (require("../../src/helpers/agentStreamRequestRegistry"))();
  target._stopRemoteProductWork = IPCHandlers.prototype._stopRemoteProductWork.bind(handlersThis);
  target._startRemoteProductWork = IPCHandlers.prototype._startRemoteProductWork.bind(handlersThis);
  target._retireDisallowedProductWork =
    IPCHandlers.prototype._retireDisallowedProductWork.bind(handlersThis);
  IPCHandlers.prototype.setupHandlers.call(handlersThis);
  await target.refreshEffectivePolicy();
});
const invoke = (channel, ...args) => handlers.get(channel)({ sender: editor }, ...args);

function revokeTranscription(restriction) {
  if (restriction === "local-only") setDeviceValues({ RequireSignIn: false });
  else {
    const policy = defaultDevicePolicy();
    policy.transcription.allowedByokProviders = ["openai"];
    setDeviceValues({ Policy: JSON.stringify(policy) });
  }
}

for (const restriction of ["local-only", "provider"]) {
  test(`native ${restriction} retirement closes realtime without committing buffered audio`, async (t) => {
    const { WebSocket, WebSocketServer } = require("ws");
    const Streaming = require("../../src/helpers/openaiRealtimeStreaming");
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await once(server, "listening");
    const frames = [];
    const audio = deferred();
    const closed = deferred();
    t.after(() => {
      for (const client of server.clients) client.terminate();
      server.close();
    });
    server.on("connection", (socket) => {
      socket.on("close", () => closed.resolve());
      socket.on("message", (message) => {
        const frame = JSON.parse(message);
        frames.push(frame.type);
        if (frame.type === "session.update")
          socket.send(JSON.stringify({ type: "session.updated" }));
        if (frame.type === "input_audio_buffer.append") audio.resolve();
        if (frame.type === "input_audio_buffer.commit") socket.close();
      });
      socket.send(JSON.stringify({ type: "session.created" }));
    });
    const streaming = new Streaming();
    t.after(() => streaming.cleanup());
    await streaming.connect({
      model: "test-model",
      createSocket: () => new WebSocket(`ws://127.0.0.1:${server.address().port}`),
    });
    streaming.sendAudio(Buffer.alloc(960));
    await audio.promise;
    target._dictationStreaming = streaming;
    target._remoteStreamPolicies.set("_dictationStreaming", {
      channel: "dictation-realtime-start",
      args: [{ mode: "byok", provider: "tinfoil-realtime" }],
    });
    revokeTranscription(restriction);
    await closed.promise;
    assert.ok(frames.includes("input_audio_buffer.append"));
    assert.equal(frames.includes("input_audio_buffer.commit"), false);
  });

  test(`native ${restriction} retirement closes Gemini Live without ending the turn`, async (t) => {
    const { WebSocketServer } = require("ws");
    const { GeminiLiveStreaming } = require("../../src/helpers/geminiLiveStreaming");
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await once(server, "listening");
    const received = [];
    const audio = deferred();
    const closed = deferred();
    t.after(() => server.close());
    server.on("connection", (socket) => {
      socket.on("close", () => closed.resolve());
      socket.on("message", (data) => {
        const message = JSON.parse(data);
        received.push(Object.keys(message.realtimeInput ?? message)[0]);
        if (message.setup) socket.send(JSON.stringify({ setupComplete: {} }));
        if (message.realtimeInput?.audio) audio.resolve();
        if (message.realtimeInput?.audioStreamEnd)
          socket.send(
            JSON.stringify({
              serverContent: { inputTranscription: { text: "revoked" }, generationComplete: true },
            })
          );
      });
    });
    const streaming = new GeminiLiveStreaming();
    t.after(() => streaming.cleanup());
    streaming.buildWebSocketUrl = () => `ws://127.0.0.1:${server.address().port}`;
    const finals = [];
    streaming.onFinalTranscript = (text) => finals.push(text);
    await streaming.connect({ token: "saved-provider-key", mode: "byok" });
    streaming.sendAudio(Buffer.alloc(1600));
    await audio.promise;
    target.geminiStreaming = streaming;
    target._remoteStreamPolicies.set("geminiStreaming", {
      channel: "gemini-streaming-start",
      args: [{ mode: "byok" }],
    });
    revokeTranscription(restriction);
    await closed.promise;
    assert.deepEqual(received, ["setup", "audio"]);
    assert.deepEqual(finals, []);
  });

  test(`native ${restriction} retirement closes Corti without flushing`, async (t) => {
    const { WebSocketServer } = require("ws");
    const CortiStreaming = require("../../src/helpers/cortiStreaming");
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await once(server, "listening");
    const received = [];
    const audio = deferred();
    const closed = deferred();
    t.after(() => server.close());
    server.on("connection", (socket) => {
      socket.on("close", () => closed.resolve());
      socket.on("message", (data, isBinary) => {
        if (isBinary) return audio.resolve();
        const { type } = JSON.parse(data);
        received.push(type);
        if (type === "config") socket.send(JSON.stringify({ type: "CONFIG_ACCEPTED" }));
        if (type === "flush") socket.send(JSON.stringify({ type: "flushed" }));
      });
    });
    const streaming = new CortiStreaming();
    t.after(() => streaming.cleanup());
    streaming.buildWebSocketUrl = () => `ws://127.0.0.1:${server.address().port}`;
    const sessionEnds = [];
    streaming.onSessionEnd = (result) => sessionEnds.push(result);
    await streaming.connect({ token: "saved-provider-key", environment: "us", tenant: "base" });
    streaming.sendAudio(Buffer.alloc(1600));
    await audio.promise;
    target.cortiStreaming = streaming;
    target._remoteStreamPolicies.set("cortiStreaming", {
      channel: "corti-streaming-start",
      args: [{}],
    });
    revokeTranscription(restriction);
    await closed.promise;
    assert.deepEqual(received, ["config"]);
    assert.deepEqual(sessionEnds, []);
  });

  test(`native ${restriction} retirement tells the realtime dictation renderer and hides its preview`, async (t) => {
    const errors = [];
    const sender = {
      id: 1,
      send: (channel, message) => channel === "dictation-realtime-error" && errors.push(message),
    };
    let hidden = 0;
    target.windowManager = new Proxy(
      { hideTranscriptionPreview: () => hidden++ },
      { get: (value, property) => (property in value ? value[property] : anything()) }
    );
    t.after(() => {
      delete target.windowManager;
      return invoke("dictation-realtime-stop");
    });
    invoke("save-tinfoil-key", "saved-provider-key");
    const started = await handlers.get("dictation-realtime-start")(
      { sender },
      { mode: "byok", provider: "tinfoil-realtime", preview: true }
    );
    assert.equal(started.success, true);
    revokeTranscription(restriction);
    assert.equal(target._dictationStreaming, null);
    assert.deepEqual(errors, [i18nMain.t("common.policyTranscriptionRestricted")]);
    assert.equal(hidden, 1);
  });

  test(`native ${restriction} retirement still closes a dictation stream whose renderer is gone`, async (t) => {
    let destroyed = false;
    const sender = {
      id: 1,
      isDestroyed: () => destroyed,
      send() {
        if (destroyed) throw new TypeError("Object has been destroyed");
      },
    };
    t.after(() => invoke("dictation-realtime-stop"));
    invoke("save-tinfoil-key", "saved-provider-key");
    const started = await handlers.get("dictation-realtime-start")(
      { sender },
      { mode: "byok", provider: "tinfoil-realtime" }
    );
    assert.equal(started.success, true);
    const stream = target._dictationStreaming;
    destroyed = true;
    revokeTranscription(restriction);
    assert.equal(target._dictationStreaming, null);
    assert.equal(stream.disconnects, 1);
  });
}

test("local-only device policy refuses direct remote IPC despite saved keys and closes warm streams", async () => {
  invoke("save-assemblyai-key", "saved-provider-key");
  assert.equal((await invoke("assemblyai-streaming-warmup", { mode: "byok" })).success, true);
  const warmed = target.assemblyAiStreaming;
  const enterprise = new AbortController();
  target.enterpriseStreamAborts.set("policy-probe", enterprise);
  setDeviceValues({ RequireSignIn: false });
  assert.equal(enterprise.signal.aborted, true);
  target.enterpriseStreamAborts.delete("policy-probe");
  assert.ok(warmed.disconnects > 0);
  assert.equal(target.assemblyAiStreaming, null);
  for (const channel of [
    "assemblyai-streaming-start",
    "cloud-health-check",
    "process-anthropic-reasoning",
    "process-enterprise-reasoning",
    "proxy-tinfoil-transcription",
    "proxy-corti-transcription",
    "proxy-gemini-transcription",
    "proxy-xai-transcription",
    "proxy-mistral-transcription",
    "proxy-assemblyai-transcription",
    "proxy-elevenlabs-transcription",
  ]) {
    assert.equal((await invoke(channel, {})).code, "DEVICE_POLICY_BLOCKED", channel);
  }
  const effective = await invoke("get-effective-policy");
  assert.equal(effective.localOnly, true);
  assert.deepEqual(effective.policy.transcription.allowedModes, ["local"]);
});

test("device backup restrictions stop backup-only uploads while note sharing preparation and team work remain allowed", async (t) => {
  withManagedApi(t);
  const policy = defaultDevicePolicy();
  policy.dataRetention.cloudBackupAllowed = false;
  policy.sharing.externalLinkSharing = "disabled";
  setDeviceValues({ Policy: JSON.stringify(policy) });
  const sent = [];
  t.mock.method(electron.net, "fetch", async (url) => {
    sent.push(url);
    return new Response(JSON.stringify({ data: {} }));
  });
  const request = (path, body, method = "POST") =>
    invoke(
      "cloud-api-request",
      {
        path,
        method,
        body,
        expectedAuthGeneration: 1,
      },
      { sharedContent: true }
    );
  assert.equal(
    (await request("/api/transcriptions/batch-create", { transcriptions: [{ text: "private" }] }))
      .code,
    "DEVICE_POLICY_BLOCKED"
  );
  assert.equal(
    (await request("/api/notes/note/share", { visibility: "link" }, "PATCH")).code,
    "DEVICE_POLICY_BLOCKED"
  );
  assert.equal(sent.length, 0);
  // A user may prepare a private cloud copy before choosing its audience.
  assert.equal(
    (
      await request("/api/notes/create", {
        client_note_id: "new-share",
        content: "share preparation",
      })
    ).success,
    true
  );
  assert.equal(
    (await request("/api/notes/update", { id: "private-note", content: "private" }, "PATCH"))
      .success,
    true
  );
  for (const id of ["shared-note", "team-note", "retracted-note"])
    assert.equal(
      (
        await request(
          "/api/notes/update",
          { id, content: "shared", ...(id === "retracted-note" ? { space_id: null } : {}) },
          "PATCH"
        )
      ).success,
      true,
      id
    );
  assert.equal(
    (await request("/api/notes/create", { space_id: "team", content: "team" })).success,
    true
  );
  assert.equal(
    (await request("/api/folders/update", { id: "team-folder", name: "team" }, "PATCH")).success,
    true
  );
  assert.equal(
    (await request("/api/notes/delete", { id: "private-note" }, "DELETE")).success,
    true
  );
  assert.equal(sent.length, 8);
});

test("backup revocation aborts a private upload while allowing an in-flight shared note update", async (t) => {
  withManagedApi(t);
  setDeviceValues({ RequireSignIn: true });
  const requests = new Map();
  t.mock.method(
    electron.net,
    "fetch",
    (url, init) =>
      new Promise((resolve, reject) => {
        requests.set(new URL(url).pathname, { signal: init.signal, resolve });
        init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
      })
  );
  const upload = invoke("cloud-api-request", {
    path: "/api/transcriptions/batch-create",
    method: "POST",
    expectedAuthGeneration: 1,
    body: { transcriptions: [{ text: "private" }] },
  });
  const shared = invoke("cloud-api-request", {
    path: "/api/notes/update",
    method: "PATCH",
    expectedAuthGeneration: 1,
    body: { id: "shared-note", content: "shared" },
  });
  for (let turn = 0; turn < 100 && requests.size < 2; turn++) await new Promise(setImmediate);
  assert.equal(requests.size, 2);
  const policy = defaultDevicePolicy();
  policy.dataRetention.cloudBackupAllowed = false;
  setDeviceValues({ Policy: JSON.stringify(policy) });
  assert.equal(requests.get("/api/transcriptions/batch-create").signal.aborted, true);
  assert.equal(requests.get("/api/notes/update").signal.aborted, false);
  requests.get("/api/notes/update").resolve(new Response(JSON.stringify({ data: {} })));
  assert.equal((await upload).code, "DEVICE_POLICY_BLOCKED");
  assert.equal((await shared).success, true);
});

test("share token rotation uses server visibility and ignores renderer provenance", async (t) => {
  withManagedApi(t);
  const policy = defaultDevicePolicy();
  policy.sharing.externalLinkSharing = "domain_only";
  setDeviceValues({ Policy: JSON.stringify(policy) });
  const methods = [];
  let visibility = "link";
  const fetch = t.mock.method(electron.net, "fetch", async (_url, init) => {
    methods.push(init.method);
    return new Response(JSON.stringify({ share: { visibility } }));
  });
  const rotate = () =>
    invoke(
      "cloud-api-request",
      {
        path: "/api/notes/note/share/rotate-token",
        method: "POST",
        expectedAuthGeneration: 1,
      },
      { shareVisibility: "domain" }
    );
  assert.equal((await rotate()).code, "DEVICE_POLICY_BLOCKED");
  assert.deepEqual(methods, ["GET"]);
  visibility = "domain";
  assert.equal((await rotate()).success, true);
  assert.deepEqual(methods, ["GET", "GET", "POST"]);
  visibility = undefined;
  assert.equal((await rotate()).code, "DEVICE_POLICY_BLOCKED");
  assert.deepEqual(methods, ["GET", "GET", "POST", "GET"]);
  const entered = deferred(),
    finish = deferred();
  let signal;
  fetch.mock.mockImplementation(async (_url, init) => {
    methods.push(init.method);
    signal = init.signal;
    entered.resolve();
    await finish.promise;
    return new Response(JSON.stringify({ share: { visibility: "domain" } }));
  });
  const pending = rotate();
  await entered.promise;
  policy.sharing.externalLinkSharing = "disabled";
  setDeviceValues({ Policy: JSON.stringify(policy) });
  assert.equal(signal.aborted, true);
  finish.resolve();
  assert.equal((await pending).code, "DEVICE_POLICY_BLOCKED");
  assert.deepEqual(methods, ["GET", "GET", "POST", "GET", "GET"]);
});

test("an invalid trusted device policy blocks remote work", async () => {
  deviceSnapshot = {
    status: "invalid",
    managed: true,
    policy: null,
    code: "DEVICE_POLICY_INVALID",
  };
  for (const listener of deviceListeners) listener(deviceSnapshot);
  assert.equal(target.effectivePolicyManager.getCurrent().code, "DEVICE_POLICY_INVALID");
  assert.equal((await invoke("cloud-health-check")).code, "DEVICE_POLICY_BLOCKED");
});

// Managed starts mint from the account, which needs an API URL.
function withManagedApi(t) {
  const previous = process.env.OPENWHISPR_API_URL;
  process.env.OPENWHISPR_API_URL = "https://api.openwhispr.test";
  t.after(() => {
    if (previous === undefined) delete process.env.OPENWHISPR_API_URL;
    else process.env.OPENWHISPR_API_URL = previous;
  });
}

// Gemini keeps one connection, warm or live, so its start reports the reuse.
const rodeWarm = (provider, property, result) =>
  provider === "gemini" ? result.usedWarmConnection : target[property].rodeWarm;

// Renderers hear about a change from the environment manager's secret-key-changed event.
test("every secret saver saves its key, including removal, without notifying windows itself", () => {
  for (const { channel, storeKey, get } of bindings) {
    for (const value of ["secret-sentinel", ""]) {
      notifications.length = 0;
      assert.deepEqual(invoke(channel, value), { success: true });
      assert.equal(environmentManager[get](), value);
      assert.deepEqual(invoke(channel, value), { success: true });
      assert.deepEqual(notifications, [], storeKey);
    }
  }
  assert.throws(
    () => invoke("save-custom-transcription-key", { key: "secret-sentinel" }),
    TypeError
  );
});

// provider, the instance it keeps, the saver of the key it reads, and the session
// token that key mints.
const STREAMING = [
  ["assemblyai", "assemblyAiStreaming", "save-assemblyai-key", (key) => `token-${key}`],
  ["deepgram", "deepgramStreaming", "save-deepgram-key", (key) => key],
  ["corti", "cortiStreaming", "save-corti-client-secret", (key) => `token-${key}`],
  ["gemini", "geminiStreaming", "save-gemini-key", (key) => key],
];

for (const [provider, property, saveChannel, tokenFor] of STREAMING) {
  test(`${provider}: a BYOK start rides the socket its warmup opened`, async () => {
    target[property] = null;
    invoke(saveChannel, "A");
    assert.deepEqual(await invoke(`${provider}-streaming-warmup`, { mode: "byok" }), {
      success: true,
    });
    const result = await invoke(`${provider}-streaming-start`, { mode: "byok" });
    assert.equal(result.success, true);
    assert.equal(rodeWarm(provider, property, result), true);
    assert.equal(target[property].token, tokenFor("A"));
  });

  test(`${provider}: a key saved after the warmup reaches the next start`, async () => {
    target[property] = null;
    invoke(saveChannel, "A");
    await invoke(`${provider}-streaming-warmup`, { mode: "byok" });
    invoke(saveChannel, "B");
    const result = await invoke(`${provider}-streaming-start`, { mode: "byok" });
    assert.equal(result.success, true);
    assert.equal(rodeWarm(provider, property, result), false);
    assert.equal(target[property].token, tokenFor("B"));
  });

  test(`${provider}: a warmup after a key save does not vouch for the socket it finds`, async () => {
    target[property] = null;
    invoke(saveChannel, "A");
    await invoke(`${provider}-streaming-warmup`, { mode: "byok" });
    invoke(saveChannel, "B");
    const warmup = await invoke(`${provider}-streaming-warmup`, { mode: "byok" });
    const result = await invoke(`${provider}-streaming-start`, { mode: "byok" });
    assert.equal(target[property].token, tokenFor("B"));
    // Gemini's warm connection is also its live one, so only a start replaces it.
    if (provider === "gemini") {
      assert.equal(warmup.alreadyWarm, true);
      assert.equal(rodeWarm(provider, property, result), false);
    } else {
      assert.deepEqual(warmup, { success: true });
      assert.equal(rodeWarm(provider, property, result), true);
    }
  });

  test(`${provider}: re-saving the unchanged key keeps the warm socket`, async () => {
    target[property] = null;
    invoke(saveChannel, "A");
    await invoke(`${provider}-streaming-warmup`, { mode: "byok" });
    invoke(saveChannel, "A");
    const result = await invoke(`${provider}-streaming-start`, { mode: "byok" });
    assert.equal(rodeWarm(provider, property, result), true);
    assert.equal(target[property].token, tokenFor("A"));
  });

  test(`${provider}: a key saved mid-session leaves the live session alone`, async () => {
    target[property] = null;
    invoke(saveChannel, "A");
    await invoke(`${provider}-streaming-warmup`, { mode: "byok" });
    await invoke(`${provider}-streaming-start`, { mode: "byok" });
    const live = target[property];
    invoke(saveChannel, "B");
    assert.equal(target[property], live);
    assert.equal(live.isConnected, true);
    assert.equal(live.disconnects, 0);
  });
}

for (const [provider, property, saveChannel] of STREAMING.filter(([name]) => name !== "corti")) {
  test(`${provider}: a key save leaves a managed warm socket in place`, async (t) => {
    withManagedApi(t);
    target[property] = null;
    assert.deepEqual(await invoke(`${provider}-streaming-warmup`, { mode: "openwhispr" }), {
      success: true,
    });
    invoke(saveChannel, "B");
    const result = await invoke(`${provider}-streaming-start`, { mode: "openwhispr" });
    assert.equal(result.success, true);
    assert.equal(rodeWarm(provider, property, result), true);
  });
}

test("managed AssemblyAI and Deepgram dictation identify their purpose for start, warmup and refresh", async (t) => {
  withManagedApi(t);
  const requests = [];
  t.mock.method(electron.net, "fetch", async (url, init) => {
    assert.equal(init.headers["Content-Type"], "application/json");
    const purpose = init.body ? JSON.parse(init.body).purpose : undefined;
    requests.push({ url, purpose });
    const allowed = purpose === "dictation";
    return {
      ok: allowed,
      status: allowed ? 200 : 403,
      json: async () =>
        allowed
          ? { token: "dictation-token" }
          : { code: "AUDIO_PURPOSE_REQUIRED", error: "An audio purpose is required." },
    };
  });
  for (const [provider, property] of [
    ["assemblyai", "assemblyAiStreaming"],
    ["deepgram", "deepgramStreaming"],
  ]) {
    target[property] = null;
    assert.equal(
      (await invoke(`${provider}-streaming-warmup`, { mode: "openwhispr" })).success,
      true
    );
    target[property] = null;
    assert.equal(
      (await invoke(`${provider}-streaming-start`, { mode: "openwhispr" })).success,
      true
    );
  }
  assert.equal(await target.deepgramStreaming.tokenRefreshFn(), "dictation-token");
  assert.deepEqual(
    requests.map(({ url }) => new URL(url).pathname),
    [
      "/api/streaming-token",
      "/api/streaming-token",
      "/api/deepgram-streaming-token",
      "/api/deepgram-streaming-token",
      "/api/deepgram-streaming-token",
    ]
  );
  assert.ok(requests.every(({ purpose }) => purpose === "dictation"));
});

for (const [provider, property, saveChannel] of STREAMING.filter(([name]) =>
  ["assemblyai", "corti"].includes(name)
)) {
  test(`${provider}: a key saved while the warmup mints is not ridden by the next start`, async (t) => {
    t.after(() => (fetchToken = mintToken));
    target[property] = null;
    invoke(saveChannel, "A");
    const minted = deferred();
    fetchToken = async (key) => {
      await minted.promise;
      return mintToken(key);
    };
    const warming = invoke(`${provider}-streaming-warmup`, { mode: "byok" });
    invoke(saveChannel, "B");
    minted.resolve();
    assert.deepEqual(await warming, { success: true });
    const result = await invoke(`${provider}-streaming-start`, { mode: "byok" });
    assert.equal(result.success, true);
    assert.equal(rodeWarm(provider, property, result), false);
    assert.equal(target[property].token, "token-B");
  });

  test(`${provider}: a start overlapping an old-key warmup does not ride its socket`, async (t) => {
    t.after(() => (fetchToken = mintToken));
    target[property] = null;
    invoke(saveChannel, "A");
    const minted = { A: deferred(), B: deferred() };
    fetchToken = async (key) => {
      await minted[key].promise;
      return mintToken(key);
    };
    const warming = invoke(`${provider}-streaming-warmup`, { mode: "byok" });
    invoke(saveChannel, "B");
    const starting = invoke(`${provider}-streaming-start`, { mode: "byok" });
    minted.A.resolve();
    // The old-key socket opens while the start is still minting with the new key.
    await warming;
    minted.B.resolve();
    const result = await starting;
    assert.equal(result.success, true);
    assert.equal(rodeWarm(provider, property, result), false);
    assert.equal(target[property].token, "token-B");
  });
}

test("assemblyai: a socket opened on the old key loses to the save, even when it wins the race", async (t) => {
  t.after(() => (fetchToken = mintToken));
  target.assemblyAiStreaming = null;
  invoke("save-assemblyai-key", "A");
  const minted = { A: deferred(), B: deferred() };
  fetchToken = async (key) => {
    await minted[key].promise;
    return mintToken(key);
  };
  const first = invoke("assemblyai-streaming-warmup", { mode: "byok" });
  invoke("save-assemblyai-key", "B");
  const second = invoke("assemblyai-streaming-warmup", { mode: "byok" });
  minted.A.resolve();
  await first;
  // The second warmup finds the first one's socket open and keeps it.
  minted.B.resolve();
  await second;
  const result = await invoke("assemblyai-streaming-start", { mode: "byok" });
  assert.equal(result.success, true);
  assert.equal(target.assemblyAiStreaming.rodeWarm, false);
  assert.equal(target.assemblyAiStreaming.token, "token-B");
});

test("gemini: live registry IDs reach the selected connection without a prefix requirement", async (t) => {
  const store = require("../../src/models/registryData.js");
  const old = store.getRegistrySnapshot();
  const next = structuredClone(old.data);
  next.transcriptionProviders
    .find((p) => p.id === "gemini")
    .models.push({
      id: "registry-google-live",
      name: "New Google model",
      description: "Fixture",
      streaming: true,
    });
  store.replaceRegistryData({ data: next, manifestVersion: old.manifestVersion + 1 });
  const originalConnect = FakeStreaming.prototype.connect;
  t.after(() => {
    store.replaceRegistryData({ data: old.data, manifestVersion: old.manifestVersion + 2 });
    FakeStreaming.prototype.connect = originalConnect;
  });
  FakeStreaming.prototype.connect = async function (options) {
    this.currentModel = options.model;
    return originalConnect.call(this, options);
  };
  target.geminiStreaming = null;
  invoke("save-gemini-key", "A");
  const result = await invoke("gemini-streaming-start", {
    mode: "byok",
    model: "registry-google-live",
  });
  assert.equal(result.success, true);
  assert.equal(target.geminiStreaming.currentModel, "registry-google-live");
  await invoke("gemini-streaming-stop");
});

test("assemblyai: a warmup while already warm resets the warm idle timer", async () => {
  target.assemblyAiStreaming = null;
  invoke("save-assemblyai-key", "A");
  await invoke("assemblyai-streaming-warmup", { mode: "byok" });
  assert.equal(target.assemblyAiStreaming.hasWarmConnection(), true);
  const result = await invoke("assemblyai-streaming-warmup", {
    mode: "byok",
    idleTimeoutMs: 60000,
  });
  assert.equal(result.alreadyWarm, true);
  assert.equal(target.assemblyAiStreaming.idleTimerResets, 1);
  assert.equal(target.assemblyAiStreaming.lastIdleTimeoutMs, 60000);
});

test("deepgram: a warmup while already warm resets the warm idle timer", async () => {
  target.deepgramStreaming = null;
  invoke("save-deepgram-key", "A");
  await invoke("deepgram-streaming-warmup", { mode: "byok" });
  assert.equal(target.deepgramStreaming.hasWarmConnection(), true);
  const result = await invoke("deepgram-streaming-warmup", {
    mode: "byok",
    idleTimeoutMs: 45000,
  });
  assert.equal(result.alreadyWarm, true);
  assert.equal(target.deepgramStreaming.idleTimerResets, 1);
  assert.equal(target.deepgramStreaming.lastIdleTimeoutMs, 45000);
});

test("corti: a warmup while already warm resets the warm idle timer", async () => {
  target.cortiStreaming = null;
  invoke("save-corti-client-secret", "A");
  await invoke("corti-streaming-warmup", { mode: "byok" });
  assert.equal(target.cortiStreaming.hasWarmConnection(), true);
  const result = await invoke("corti-streaming-warmup", {
    mode: "byok",
    idleTimeoutMs: 30000,
  });
  assert.equal(result.alreadyWarm, true);
  assert.equal(target.cortiStreaming.idleTimerResets, 1);
  assert.equal(target.cortiStreaming.lastIdleTimeoutMs, 30000);
});

test("gemini: idle warm connection closes on timeout and active start cancels the timer", async () => {
  target.geminiStreaming = null;
  invoke("save-gemini-key", "A");

  const warmRes = await invoke("gemini-streaming-warmup", { mode: "byok", idleTimeoutMs: 40 });
  assert.equal(warmRes.success, true);
  assert.equal(target.geminiStreaming.isConnected, true);

  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(target.geminiStreaming.isConnected, false);

  await invoke("gemini-streaming-warmup", { mode: "byok", idleTimeoutMs: 40 });
  const startRes = await invoke("gemini-streaming-start", { mode: "byok" });
  assert.equal(startRes.success, true);
  assert.equal(startRes.usedWarmConnection, true);

  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(target.geminiStreaming.isConnected, true);

  await invoke("gemini-streaming-stop");
  assert.equal(target.geminiStreaming.isConnected, false);
});

test("gemini: a warm socket never crosses between managed and BYOK", async (t) => {
  withManagedApi(t);
  target.geminiStreaming = null;
  invoke("save-gemini-key", "A");
  await invoke("gemini-streaming-warmup", { mode: "openwhispr" });
  let result = await invoke("gemini-streaming-start", { mode: "byok" });
  assert.equal(result.usedWarmConnection, false);
  assert.equal(target.geminiStreaming.token, "A");
  await invoke("gemini-streaming-stop");
  await invoke("gemini-streaming-warmup", { mode: "byok" });
  result = await invoke("gemini-streaming-start", { mode: "openwhispr" });
  assert.equal(result.usedWarmConnection, false);
  assert.equal(target.geminiStreaming.token, "token-Bearer account");
});

for (const inFlight of [false, true]) {
  test(`gemini: changing the live model replaces a ${inFlight ? "connecting" : "ready"} warm socket`, async (t) => {
    target.geminiStreaming = null;
    invoke("save-gemini-key", "A");
    const originalConnect = FakeStreaming.prototype.connect;
    const entered = deferred();
    const gate = deferred();
    t.after(() => {
      FakeStreaming.prototype.connect = originalConnect;
      gate.resolve();
    });
    FakeStreaming.prototype.connect = async function (options) {
      this.currentModel = options.model;
      if (options.model === "gemini-old-live") {
        entered.resolve();
        if (inFlight) await gate.promise;
      }
      return originalConnect.call(this, options);
    };
    const warmup = invoke("gemini-streaming-warmup", { mode: "byok", model: "gemini-old-live" });
    await entered.promise;
    if (!inFlight) await warmup;
    const start = invoke("gemini-streaming-start", { mode: "byok", model: "gemini-next-live" });
    gate.resolve();
    await warmup;
    const result = await start;
    assert.equal(result.success, true);
    assert.equal(result.usedWarmConnection, false);
    assert.equal(target.geminiStreaming.currentModel, "gemini-next-live");
    await invoke("gemini-streaming-stop");
  });
}

test("gemini: microphone frames during a model switch reach only the requested model", async (t) => {
  target.geminiStreaming = null;
  invoke("save-gemini-key", "A");
  const originalConnect = FakeStreaming.prototype.connect;
  const entered = deferred();
  const gate = deferred();
  const received = new Map();
  t.after(() => {
    FakeStreaming.prototype.connect = originalConnect;
    gate.resolve();
  });
  FakeStreaming.prototype.connect = async function (options) {
    this.currentModel = options.model;
    received.set(options.model, []);
    this.sendAudio = (bytes) => {
      received.get(this.currentModel).push(Buffer.from(bytes));
      return true;
    };
    if (options.model === "gemini-old-live") {
      entered.resolve();
      await gate.promise;
    }
    return originalConnect.call(this, options);
  };
  const warmup = invoke("gemini-streaming-warmup", { mode: "byok", model: "gemini-old-live" });
  await entered.promise;
  const starting = invoke("gemini-streaming-start", { mode: "byok", model: "gemini-next-live" });
  const send = (bytes) => eventHandlers.get("gemini-streaming-send")({ sender: editor }, bytes);
  send(Buffer.from([1, 2]));
  gate.resolve();
  await warmup;
  assert.equal((await starting).success, true);
  send(Buffer.from([3, 4]));
  assert.deepEqual(received.get("gemini-old-live"), []);
  assert.deepEqual(Buffer.concat(received.get("gemini-next-live")), Buffer.from([1, 2, 3, 4]));
  await invoke("gemini-streaming-stop");
});

test("Sarvam mic-only warmup preserves the existing socket's policy owner", async (t) => {
  t.after(() => invoke("dictation-realtime-stop"));
  invoke("save-openai-key", "A");
  await invoke("dictation-realtime-warmup", { mode: "byok", provider: "openai-realtime" });
  const owner = target._remoteStreamPolicies.get("_dictationStreaming");
  assert.equal(owner.streaming, target._dictationStreaming);
  await invoke("dictation-realtime-warmup", { mode: "byok", provider: "sarvam" });
  assert.equal(target._remoteStreamPolicies.get("_dictationStreaming"), owner);
});

// Tinfoil reads the saved key whatever the transcription mode says.
for (const [provider, saveChannel, mode] of [
  ["openai-realtime", "save-openai-key", "byok"],
  ["tinfoil-realtime", "save-tinfoil-key", "byok"],
  ["tinfoil-realtime", "save-tinfoil-key", "openwhispr"],
  ["orukeet", "save-custom-transcription-key", "byok"],
]) {
  const options = { mode, provider, baseUrl: "https://example.com/v1" };

  test(`${provider} (${mode}): a start rides the connection its warmup opened`, async (t) => {
    t.after(() => invoke("dictation-realtime-stop"));
    target._dictationStreaming = null;
    invoke(saveChannel, "A");
    assert.deepEqual(await invoke("dictation-realtime-warmup", options), { success: true });
    const warmed = target._dictationStreaming;
    assert.equal((await invoke("dictation-realtime-start", options)).success, true);
    assert.equal(target._dictationStreaming, warmed);
    assert.equal(warmed.token, "A");
  });

  test(`${provider} (${mode}): a key saved after the warmup reaches the next start`, async (t) => {
    t.after(() => invoke("dictation-realtime-stop"));
    target._dictationStreaming = null;
    invoke(saveChannel, "A");
    await invoke("dictation-realtime-warmup", options);
    const warmed = target._dictationStreaming;
    invoke(saveChannel, "B");
    assert.equal((await invoke("dictation-realtime-start", options)).success, true);
    assert.notEqual(target._dictationStreaming, warmed);
    assert.equal(target._dictationStreaming.token, "B");
  });

  test(`${provider} (${mode}): a key saved mid-session leaves the live session alone`, async (t) => {
    t.after(() => invoke("dictation-realtime-stop"));
    target._dictationStreaming = null;
    invoke(saveChannel, "A");
    await invoke("dictation-realtime-warmup", options);
    await invoke("dictation-realtime-start", options);
    const live = target._dictationStreaming;
    invoke(saveChannel, "B");
    assert.equal(target._dictationStreaming, live);
    assert.equal(live.isConnected, true);
    assert.equal(live.disconnects, 0);
  });
}

test("openai-realtime: a key save leaves a managed warm connection in place", async (t) => {
  withManagedApi(t);
  t.after(() => invoke("dictation-realtime-stop"));
  const options = { mode: "openwhispr", provider: "openai-realtime" };
  target._dictationStreaming = null;
  assert.deepEqual(await invoke("dictation-realtime-warmup", options), { success: true });
  const warmed = target._dictationStreaming;
  invoke("save-openai-key", "B");
  assert.equal((await invoke("dictation-realtime-start", options)).success, true);
  assert.equal(target._dictationStreaming, warmed);
});

test("an unknown realtime provider still fails closed", async () => {
  const result = await invoke("dictation-realtime-warmup", { mode: "byok", provider: "unknown" });
  assert.equal(result.success, false);
  assert.match(result.error, /Unsupported realtime token provider/);
});

const setWorkspacePolicy = (snapshot) => {
  workspacePolicy = {
    ...snapshot,
    accountId: "personal-account",
    authGeneration,
    revision: ++policyRevision,
  };
  target.effectivePolicyManager.updateWorkspace(workspacePolicy);
};

test("a pending workspace decision applies new device denials selectively to main requests and sockets", (t) => {
  const previousWorkspace = workspacePolicy;
  const denied = new AbortController();
  const allowed = new AbortController();
  const blockedStream = new FakeStreaming();
  const allowedStream = new FakeStreaming();
  blockedStream.isConnected = true;
  allowedStream.isConnected = true;
  t.after(() => {
    target._productRequests.delete(denied);
    target._productRequests.delete(allowed);
    target.assemblyAiStreaming = null;
    target.deepgramStreaming = null;
    target._remoteStreamPolicies.delete("assemblyAiStreaming");
    target._remoteStreamPolicies.delete("deepgramStreaming");
    workspacePolicy = previousWorkspace;
    target.effectivePolicyManager.updateWorkspace(previousWorkspace);
  });
  target._productRequests.set(denied, {
    channel: "cloud-reason",
    args: [],
    accountId: "personal-account",
    remote: true,
  });
  target._productRequests.set(allowed, {
    channel: "cloud-transcribe",
    args: [],
    accountId: "personal-account",
    remote: true,
  });
  for (const [property, streaming, channel] of [
    ["assemblyAiStreaming", blockedStream, "assemblyai-streaming-start"],
    ["deepgramStreaming", allowedStream, "deepgram-streaming-start"],
  ]) {
    target[property] = streaming;
    target._remoteStreamPolicies.set(property, {
      channel,
      args: [{ mode: "byok" }],
      accountId: "personal-account",
    });
  }
  workspacePolicy = null;
  target.effectivePolicyManager.invalidate();
  assert.equal(denied.signal.aborted, false);
  assert.equal(allowed.signal.aborted, false);
  const policy = defaultDevicePolicy();
  policy.llm.allowedModes = ["local"];
  policy.transcription.allowedByokProviders = ["deepgram"];
  setDeviceValues({ Policy: JSON.stringify(policy) });
  assert.equal(target.effectivePolicyManager.getCurrent().status, "loading");
  assert.equal(denied.signal.aborted, true);
  assert.equal(allowed.signal.aborted, false);
  assert.equal(blockedStream.isConnected, false);
  assert.equal(target.assemblyAiStreaming, null);
  assert.equal(allowedStream.isConnected, true);
  assert.equal(target.deepgramStreaming, allowedStream);
});

test("valid inference restrictions retire active provider streams without disabling independent remote features", async () => {
  invoke("save-assemblyai-key", "saved-provider-key");
  assert.equal((await invoke("assemblyai-streaming-start", { mode: "byok" })).success, true);
  const streaming = target.assemblyAiStreaming;
  const policy = defaultDevicePolicy();
  policy.transcription.allowedModes = ["local"];
  policy.llm.allowedModes = ["local"];
  setDeviceValues({ Policy: JSON.stringify(policy) });
  assert.ok(streaming.disconnects > 0);
  assert.equal(target.assemblyAiStreaming, null);
  const current = target.effectivePolicyManager.getCurrent();
  assert.equal(current.success, true);
  assert.equal(current.localOnly, false);
  assert.equal(current.policy.features.webSearchEnabled, true);
  assert.equal(current.policy.features.connectorsEnabled, true);
  assert.equal(current.policy.dataRetention.cloudBackupAllowed, true);
  // Read from the registered handlers, so a provider added without its policy rule fails here.
  const proxyChannels = [...handlers.keys()].filter((channel) =>
    /^proxy-.+-transcription$/.test(channel)
  );
  assert.ok(proxyChannels.includes("proxy-elevenlabs-transcription"));
  assert.ok(proxyChannels.includes("proxy-assemblyai-transcription"));
  assert.ok(proxyChannels.includes("proxy-zoom-scribe-transcription"));
  for (const channel of proxyChannels)
    assert.equal((await invoke(channel, {})).code, "DEVICE_POLICY_BLOCKED", channel);
  for (const path of [
    "/api/reason",
    "/api/transcribe",
    "/api/agent/stream",
    "/api/agent/screen-context",
    "/api/stt/orukeet/session",
  ])
    assert.equal(
      (
        await invoke("cloud-api-request", {
          path,
          method: "POST",
          expectedAuthGeneration: 1,
          body: { text: "private" },
        })
      ).code,
      "DEVICE_POLICY_BLOCKED"
    );
  const messages = [];
  const sender = {
    id: 1,
    isDestroyed: () => false,
    send: (...args) => messages.push(args),
    once() {},
    removeListener() {},
  };
  await eventHandlers.get("cloud-agent-stream-start")({ sender }, "blocked-agent", [
    { role: "user", content: "private" },
  ]);
  assert.equal(messages[0][0], "cloud-agent-stream-error");
  assert.equal(messages[0][1].code, "DEVICE_POLICY_BLOCKED");
});

// A token rotation leaves the verdict loading, and with a device policy the
// verdict on its way is managed: work it allowed must still finish.
test("a token rotation on a managed device lets a request already in flight finish", async (t) => {
  withManagedApi(t);
  t.after(() => {
    authGeneration = 1;
  });
  setDeviceValues({ RequireSignIn: true });
  const sent = deferred();
  const answer = deferred();
  t.mock.method(electron.net, "fetch", () => {
    sent.resolve();
    return answer.promise;
  });
  const pending = invoke("cloud-health-check");
  await sent.promise;
  authGeneration++;
  assert.equal(target.effectivePolicyManager.getCurrent().status, "loading");
  assert.equal(target.effectivePolicyManager.getCurrent().managed, true);
  answer.resolve({ ok: true, status: 200 });
  assert.deepEqual(await pending, { ok: true, status: 200 });
});

test("a token rotation on a managed device doesn't cut off an agent answer", async (t) => {
  withManagedApi(t);
  t.after(() => {
    authGeneration = 1;
  });
  setDeviceValues({ RequireSignIn: true });
  const sent = deferred();
  let body;
  t.mock.method(electron.net, "fetch", async () => {
    sent.resolve();
    return new Response(
      new ReadableStream({
        start(controller) {
          body = controller;
        },
      })
    );
  });
  const messages = [];
  const sender = {
    id: 1,
    isDestroyed: () => false,
    send: (channel) => messages.push(channel),
    once() {},
    removeListener() {},
  };
  const streaming = eventHandlers.get("cloud-agent-stream-start")({ sender }, "rotating-agent", [
    { role: "user", content: "hello" },
  ]);
  await sent.promise;
  authGeneration++;
  body.enqueue(new TextEncoder().encode('{"type":"text","text":"answer"}\n'));
  body.close();
  await streaming;
  assert.deepEqual(messages, ["cloud-agent-stream-chunk", "cloud-agent-stream-end"]);
});

test("valid local-only policy refreshes retain permitted local work", () => {
  setDeviceValues({ RequireSignIn: false });
  const local = new AbortController();
  const remote = new AbortController();
  target._productRequests.set(local, { channel: "transcribe-audio-file", args: [], remote: false });
  target._productRequests.set(remote, { channel: "cloud-transcribe", args: [], remote: true });
  const policy = defaultDevicePolicy();
  policy.dataRetention.audioRetentionMaxDays = 7;
  setDeviceValues({ RequireSignIn: false, Policy: JSON.stringify(policy) });
  assert.equal(local.signal.aborted, false);
  assert.equal(remote.signal.aborted, true);
  target._productRequests.delete(local);
  target._productRequests.delete(remote);
});

for (const [provider, property] of [
  ["AssemblyAI", "assemblyAiStreaming"],
  ["Deepgram", "deepgramStreaming"],
  ["Corti", "cortiStreaming"],
]) {
  for (const restriction of ["mode", "local-only"]) {
    test(`policy retirement closes real warm ${provider} clients under ${restriction}`, (t) => {
      const Streaming = require(`../../src/helpers/${property}`);
      const streaming = new Streaming();
      const close = t.mock.fn();
      streaming.warmConnection = { readyState: 1, close, ping() {}, send() {} };
      streaming.warmConnectionReady = true;
      streaming.warmConnectionOptions = { mode: "byok" };
      streaming.cacheToken?.("test-token");
      streaming.startKeepAlive();
      streaming.scheduleRewarm?.();
      streaming.scheduleProactiveRefresh?.();
      t.after(() => {
        if (streaming.cleanupAll) streaming.cleanupAll();
        else streaming.cleanupWarmConnection();
      });
      target[property] = streaming;
      target._remoteStreamPolicies.set(property, {
        channel: `${provider.toLowerCase()}-streaming-warmup`,
        args: [{ mode: "byok" }],
      });
      const policy = defaultDevicePolicy();
      policy.transcription.allowedModes = ["local"];
      setDeviceValues({
        Policy: JSON.stringify(policy),
        ...(restriction === "local-only" ? { RequireSignIn: false } : {}),
      });
      assert.equal(target[property], null);
      assert.equal(close.mock.callCount(), 1);
      assert.equal(streaming.warmConnection, null);
      assert.equal(streaming.keepAliveInterval, null);
      assert.equal(streaming.rewarmTimer ?? null, null);
      assert.equal(streaming.proactiveRefreshTimer ?? null, null);
    });
  }
}

test("provider connection revocation aborts its probe and prevents fallback transmission", async (t) => {
  const requests = [];
  const probe = async (url, init) => {
    requests.push({ url, signal: init.signal });
    setDeviceValues({ RequireSignIn: false });
    return Response.json({}, { status: 404 });
  };
  t.mock.method(globalThis, "fetch", probe);
  t.mock.method(electron.net, "fetch", probe);
  const result = await invoke("test-provider-connection", {
    scope: "transcription",
    provider: "custom",
    baseUrl: "https://revoked-speech.example.test",
    apiKey: "saved-key",
  });
  assert.equal(result.code, "DEVICE_POLICY_BLOCKED");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].signal.aborted, true);
});

test("screen context pre-uploads in parallel, sends screenContextId, and falls back inline on 409", async (t) => {
  const previousApiUrl = process.env.OPENWHISPR_API_URL;
  process.env.OPENWHISPR_API_URL = "https://api.openwhispr.test";
  const screenContextCapture = require("../../src/helpers/screenContextCapture");
  const targetReady = deferred();
  const capturedBounds = [];
  target.windowManager = { controlPanelWindow: null };
  target.textEditMonitor = {
    lastTargetPid: null,
    _captureTargetPromise: targetReady.promise.then(() => {
      target.textEditMonitor.lastTargetPid = 777;
      target.textEditMonitor._captureTargetPromise = null;
    }),
    getTargetWindowBounds: async (pid) => ({ x: pid, y: 20, width: 1200, height: 800 }),
    getAppContext: async (pid) => ({
      appName: `Cursor\n(${pid})`,
      windowTitle: 'chatTurnEngine.ts — "OpenWhispr"',
      urlHost: "github.com",
    }),
  };
  t.after(() => {
    process.env.OPENWHISPR_API_URL = previousApiUrl;
    delete target.windowManager;
    delete target.textEditMonitor;
  });

  t.mock.method(screenContextCapture, "captureActiveDisplay", async (bounds) => {
    capturedBounds.push(bounds);
    return { mediaType: "image/jpeg", data: "/9j/4AAQSkZJRgABAQAAAQABAAD/2w==" };
  });

  const requests = [];
  let streamCalls = 0;
  t.mock.method(electron.net, "fetch", async (url, init) => {
    const parsedBody = init?.body ? JSON.parse(init.body) : null;
    requests.push({ url: String(url), body: parsedBody });
    if (String(url).endsWith("/api/agent/screen-context")) {
      return new Response(
        JSON.stringify({
          screenContextId: "11111111-2222-4333-8444-555555555555",
          expiresInSeconds: 180,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (String(url).endsWith("/api/agent/stream")) {
      streamCalls += 1;
      if (streamCalls === 1) {
        return new Response('{"type":"text","text":"First reply"}\n', { status: 200 });
      }
      if (streamCalls === 2) {
        return new Response(JSON.stringify({ error: "Expired", code: "SCREEN_CONTEXT_EXPIRED" }), {
          status: 409,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response('{"type":"text","text":"Fallback reply"}\n', { status: 200 });
    }
    return new Response("{}", { status: 200 });
  });

  const capturing = invoke("capture-screen-context", { preuploadCloud: true });
  targetReady.resolve();
  const captured = await capturing;

  assert.deepEqual(capturedBounds, [{ x: 777, y: 20, width: 1200, height: 800 }]);
  assert.deepEqual(captured.activeWindow, {
    appName: "Cursor (777)",
    windowTitle: 'chatTurnEngine.ts — "OpenWhispr"',
    urlHost: "github.com",
  });

  // Let the background pre-upload settle.
  await new Promise(setImmediate);
  await new Promise(setImmediate);

  const chunks = [];
  const sender = {
    id: 1,
    isDestroyed: () => false,
    send: (channel, payload) => chunks.push([channel, payload]),
    once() {},
    removeListener() {},
  };

  await eventHandlers.get("cloud-agent-stream-start")(
    { sender },
    "req-fast",
    [{ role: "user", content: "What is on screen?" }],
    { screenContext: { mediaType: captured.mediaType, data: captured.data } }
  );
  const firstStreamReq = requests.find((r) => r.url.endsWith("/api/agent/stream"));
  assert.equal(firstStreamReq.body.screenContextId, "11111111-2222-4333-8444-555555555555");
  assert.equal(firstStreamReq.body.screenContext, undefined);

  // Simulate cache expiry on the server (409) -> transparent inline retry.
  chunks.length = 0;
  await eventHandlers.get("cloud-agent-stream-start")(
    { sender },
    "req-expired",
    [{ role: "user", content: "Try again" }],
    { screenContext: { mediaType: captured.mediaType, data: captured.data } }
  );
  const streamReqs = requests.filter((r) => r.url.endsWith("/api/agent/stream"));
  assert.equal(streamReqs.length, 3);
  assert.equal(streamReqs[1].body.screenContextId, "11111111-2222-4333-8444-555555555555");
  assert.equal(streamReqs[2].body.screenContextId, undefined);
  assert.equal(streamReqs[2].body.screenContext.data, captured.data);
  assert.equal(chunks[0][0], "cloud-agent-stream-chunk");
  assert.equal(chunks[0][1].chunk.text, "Fallback reply");
});
