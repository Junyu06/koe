const { withDevicePolicy } = require("./harness/devicePolicy");
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const fs = require("node:fs");
const path = require("node:path");

const handlersModulePath = require.resolve("../../src/helpers/ipcHandlers");
const originalLoad = Module._load;

// Captures every ipcMain.handle registration and every net.fetch request so the
// registered handler closures can be invoked directly against a fake `this`.
const handlers = new Map();
const eventHandlers = new Map();
const fetches = [];
let tinfoilBehavior = async () => ({ text: "tinfoil text", model: "tinfoil-model" });
let selfHostedHeaders = JSON.stringify({
  dictation: [{ name: "X-API-Key", value: "dictation-key" }],
  upload: [{ name: "X-API-Key", value: "upload-key" }],
});
let policySnapshot = { success: true, managed: false };
// A lookup that doesn't answer until the test lets it.
let policyLookupGate = null;
let accountWorkspaces = [];
const broadcasts = [];
let tokenState = { token: "test-token", generation: 1 };
let fetchResponse = () => ({
  ok: true,
  status: 200,
  json: async () => ({ text: "transcribed" }),
  text: async () => JSON.stringify({ text: "transcribed" }),
});

const electronStub = {
  app: {
    getPath: () => "/tmp",
    getName: () => "test",
    getVersion: () => "0.0.0",
    isPackaged: false,
    on: () => {},
    requestSingleInstanceLock: () => true,
  },
  ipcMain: {
    handle: (channel, fn) => handlers.set(channel, fn),
    on: (channel, fn) => eventHandlers.set(channel, fn),
    removeHandler: () => {},
  },
  net: {
    fetch: async (url, init) => {
      if (String(url).endsWith("/api/workspaces")) {
        return { ok: true, json: async () => ({ data: accountWorkspaces }) };
      }
      fetches.push({ url: String(url), init });
      return fetchResponse(String(url), init);
    },
  },
  BrowserWindow: class BrowserWindow {
    static getAllWindows() {
      return [];
    }
    // Cloud retries need a window to read auth from; a sender opts in with one.
    static fromWebContents(sender) {
      return sender?.window ?? null;
    }
  },
  shell: {},
  dialog: {},
  screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 0, height: 0 } }) },
  systemPreferences: { getMediaAccessStatus: () => "granted" },
  session: {
    fromPartition: () => ({
      webRequest: { onBeforeSendHeaders: () => {} },
      fetch: (url, init) => electronStub.net.fetch(url, init),
      closeAllConnections: async () => {},
    }),
  },
  clipboard: {},
  nativeImage: {},
  globalShortcut: {},
  utilityProcess: {},
  MessageChannelMain: class {},
};

// A 44-byte RIFF header is enough for isWavFormat, which only sniffs the magic.
const WAV_BUFFER = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.alloc(4),
  Buffer.from("WAVE"),
  Buffer.alloc(32),
]);
const CONVERTED_WAV = Buffer.concat([WAV_BUFFER, Buffer.from("converted")]);
// Just over the inline upload limit, so an OpenWhispr Cloud retry is chunked.
const CHUNKED_BUFFER = Buffer.alloc(4 * 1024 * 1024 + 1);
const CLOUD_CHUNKS = ["chunk-000.mp3", "chunk-001.mp3", "chunk-002.mp3", "chunk-003.mp3"];

// Conversion is mocked rather than run: spawning ffmpeg from a unit test would
// make it slow and dependent on the runner having a usable binary.
const wavConversions = [];
let convertBehavior = async () => CONVERTED_WAV;
let prepareUploadBehavior;
let localReasoningBehavior = async () => "local output";
let localReasoningCancel = () => {};

// ffmpeg's segmenter, faked: writes `count` pieces of about a second of 128 kbps
// MP3 each where it is told (smaller ones read as a sliver and are dropped). A
// short upload is one piece, so OpenRouter upload tests written before chunking
// still make exactly one request.
const splitCalls = [];
const piecesOf = (count) => async (_inputPath, outputDir) => {
  const fs = require("node:fs");
  const path = require("node:path");
  const chunkPaths = [];
  for (let i = 0; i < count; i++) {
    const piece = path.join(outputDir, `chunk-${String(i).padStart(3, "0")}.mp3`);
    fs.writeFileSync(piece, Buffer.alloc(16_000, i));
    chunkPaths.push(piece);
  }
  return { chunkPaths, durationSeconds: count * 240 };
};
let splitBehavior = piecesOf(1);
// The OpenWhispr Cloud retry's chunker, faked: four tiny pieces.
const cloudChunks = async (_inputPath, chunkDir) => {
  const chunkPaths = CLOUD_CHUNKS.map((name) => path.join(chunkDir, name));
  for (const chunkPath of chunkPaths) fs.writeFileSync(chunkPath, "audio");
  return { chunkPaths, durationSeconds: 120 };
};

const cortiCalls = [];
const tinfoilCalls = [];
const textUpdates = [];
const statusUpdates = [];
let parakeetBehavior = async () => ({ success: true, text: "local text" });
let whisperBehavior = async () => ({ success: true, text: "whisper text" });
let cortiBehavior = async () => ({ text: "corti text" });

// Kept installed for the whole file: the corti client is require()d lazily at
// handler invocation time, not at module load.
Module._load = function loadWithMocks(request, parent, isMain) {
  if (request === "electron") return electronStub;
  if (parent?.filename === handlersModulePath) {
    if (request === "../services/localReasoningBridge")
      return {
        default: {
          processText: (...args) => localReasoningBehavior(...args),
          cancel: (id) => localReasoningCancel(id),
        },
      };
    if (request === "./providerUploadAudio") {
      const real = originalLoad.call(this, request, parent, isMain);
      return {
        ...real,
        prepareProviderUpload: (...args) =>
          prepareUploadBehavior
            ? prepareUploadBehavior(...args)
            : real.prepareProviderUpload(...args),
      };
    }
    if (request === "./cortiTranscription") {
      return {
        transcribeAudio: async (opts) => {
          cortiCalls.push(opts);
          return cortiBehavior(opts);
        },
      };
    }
    if (request === "./tinfoilTranscription") {
      return {
        transcribeWithTinfoil: async (opts) => {
          tinfoilCalls.push(opts);
          return tinfoilBehavior(opts);
        },
        getTinfoilChatModels: () => [],
      };
    }
    if (request === "./workspacePolicyManager")
      return {
        ...originalLoad.call(this, request, parent, isMain),
        createWorkspacePolicyManager: () => ({
          getPolicy: async ({ expectedAuthGeneration = tokenState.generation }) => {
            await policyLookupGate;
            return {
              ...policySnapshot,
              accountId: "account-a",
              authGeneration: expectedAuthGeneration,
            };
          },
          heldPolicy: () => null,
        }),
      };
    if (request === "./tokenStore") {
      return {
        ...originalLoad.call(this, request, parent, isMain),
        get: () => tokenState.token,
        getState: () => ({ ...tokenState }),
      };
    }
    // Chunk retries back off for seconds; the tests only need them to happen.
    if (request === "./cloudChunkPolicy")
      return { ...originalLoad.call(this, request, parent, isMain), chunkRetryDelayMs: () => 0 };
    if (request === "./accountScopeBinding")
      return {
        ...originalLoad.call(this, request, parent, isMain),
        resolveActiveAccountScope: ({ generation }) => ({
          accountId: "account-a",
          authGeneration: generation,
        }),
      };
    if (request === "./windowBroadcast") {
      return { broadcastToWindows: (...args) => broadcasts.push(args) };
    }
    if (request === "./ffmpegUtils") {
      const real = originalLoad.call(this, request, parent, isMain);
      return {
        ...real,
        convertBufferToWav: async (buffer, options) => {
          wavConversions.push(buffer);
          return convertBehavior(buffer, options);
        },
        splitAudioFile: (inputPath, outputDir, options) => {
          splitCalls.push({ inputPath, outputDir, options });
          return splitBehavior(inputPath, outputDir, options);
        },
      };
    }
  }
  return originalLoad.call(this, request, parent, isMain);
};

// A permissive `this` for setupHandlers: registration only stores closures, so
// any manager not exercised by the retry handler can be an inert stub.
function anything() {
  return new Proxy(function () {}, {
    get: (t, prop) => {
      if (prop === Symbol.toPrimitive || prop === "toString") return () => "";
      if (prop === "then") return undefined;
      return anything();
    },
    apply: () => anything(),
  });
}

function buildFakeThis() {
  let sarvamKey = "saved-sarvam-key";
  const dbRows = new Map([
    [7, { id: 7, audio_duration_ms: 1200 }],
    [8, { id: 8, audio_duration_ms: 1200 }],
    [9, { id: 9, audio_duration_ms: 1200 }],
  ]);
  const target = {
    sessionId: "test-session",
    _enterpriseAudioBinding: null,
    _enterpriseAudioOwner: null,
    _enterpriseAudioScope: null,
    _enterpriseAudioScopeRevision: 0,
    audioStorageManager: {
      // 7 is a stored WebM recording, 8 one already in WAV, 9 one too large to
      // upload inline.
      getAudioBuffer: (id) =>
        id === 7
          ? Buffer.from([1, 2, 3])
          : id === 8
            ? WAV_BUFFER
            : id === 9
              ? CHUNKED_BUFFER
              : null,
    },
    databaseManager: {
      activeAccountId: null,
      updateTranscriptionText: (id, text) => textUpdates.push({ id, text }),
      updateTranscriptionStatus: (id, status) => statusUpdates.push({ id, status }),
      updateTranscriptionAudio: () => {},
      getTranscriptionById: (id) => dbRows.get(id),
    },
    parakeetManager: {
      transcribeLocalParakeet: (buffer, options) => parakeetBehavior(buffer, options),
    },
    whisperManager: {
      serverManager: { isAvailable: () => true },
      transcribeLocalWhisper: (buffer, options) => whisperBehavior(buffer, options),
    },
    _resolveWhisperVadOptions: () => ({}),
    environmentManager: {
      getOpenAIKey: () => "sk-openai",
      getGroqKey: () => "gk-groq",
      getMistralKey: () => "mk-mistral",
      getSarvamKey: () => sarvamKey,
      saveSarvamKey: (key) => {
        sarvamKey = key;
      },
      getXaiKey: () => "xk-xai",
      getTinfoilKey: () => "tk-tinfoil",
      getAssemblyAIKey: () => "aai-assemblyai",
      getElevenlabsKey: () => "xi-elevenlabs",
      getOpenrouterKey: () => "ork-openrouter",
      getCustomTranscriptionKey: () => "ck-custom",
      getSelfHostedSttHeaders: () => selfHostedHeaders,
      getCortiClientId: () => "corti-id",
      getCortiClientSecret: () => "corti-secret",
    },
  };
  return new Proxy(target, {
    get: (t, prop) => (prop in t ? t[prop] : anything()),
  });
}

let retryHandler;
let fakeThis;
test.before(async (t) => {
  const originalApiUrl = process.env.OPENWHISPR_API_URL;
  process.env.OPENWHISPR_API_URL = "https://api.openwhispr.test";
  t.after(() => {
    if (originalApiUrl === undefined) delete process.env.OPENWHISPR_API_URL;
    else process.env.OPENWHISPR_API_URL = originalApiUrl;
  });
  delete require.cache[handlersModulePath];
  const IPCHandlers = require(handlersModulePath);
  const Ctor = IPCHandlers.default || IPCHandlers;
  fakeThis = buildFakeThis();
  fakeThis.transcribeLocalFile = Ctor.prototype.transcribeLocalFile.bind(fakeThis);
  fakeThis._retireDisallowedProductWork =
    Ctor.prototype._retireDisallowedProductWork.bind(fakeThis);
  Ctor.prototype.setupHandlers.call(withDevicePolicy(fakeThis));
  await fakeThis.refreshEffectivePolicy();
  retryHandler = handlers.get("retry-transcription");
  assert.ok(retryHandler, "retry-transcription must be registered");
});

// Tests that switch the token restore an older generation afterwards, which a
// real token never does; the effective policy re-reads the restored identity.
test.beforeEach(() => fakeThis.refreshEffectivePolicy());

test.after(() => {
  Module._load = originalLoad;
});

const invoke = (settings, id = 7) => retryHandler({ sender: {} }, id, settings);

test("retry: corti routes to the corti client, never OpenAI", async () => {
  fetches.length = 0;
  const result = await invoke({
    cloudTranscriptionProvider: "corti",
    cloudTranscriptionMode: "byok",
    transcriptionMode: "providers",
    cortiEnvironment: "eu",
    cortiTenant: "acme",
    preferredLanguage: "auto",
  });
  assert.equal(result.success, true);
  assert.equal(cortiCalls.length, 1);
  assert.equal(cortiCalls[0].environment, "eu");
  assert.equal(cortiCalls[0].tenant, "acme");
  assert.equal(cortiCalls[0].language, "en");
  assert.equal(fetches.length, 0, "corti retry must not touch HTTP endpoints");
});

test("retry: custom misconfiguration fails closed with a coded error", async () => {
  fetches.length = 0;
  for (const cloudTranscriptionBaseUrl of ["", "https://api.openai.com/v1", "not a url"]) {
    const result = await invoke({
      cloudTranscriptionProvider: "custom",
      cloudTranscriptionMode: "byok",
      transcriptionMode: "providers",
      cloudTranscriptionBaseUrl,
    });
    assert.equal(result.success, false, cloudTranscriptionBaseUrl);
    assert.equal(result.code, "CUSTOM_ENDPOINT_INVALID", cloudTranscriptionBaseUrl);
  }
  assert.equal(fetches.length, 0);
});

test("retry: openwhispr cloud masks a leftover BYOK misconfiguration", async () => {
  fetches.length = 0;
  const result = await invoke({
    cloudTranscriptionProvider: "custom",
    cloudTranscriptionMode: "openwhispr",
    transcriptionMode: "providers",
    cloudTranscriptionBaseUrl: "",
  });
  // BrowserWindow.fromWebContents is stubbed to null, so the cloud branch
  // produces no result — but the route error must NOT surface.
  assert.equal(result.success, false);
  assert.notEqual(result.code, "CUSTOM_ENDPOINT_INVALID");
  assert.match(result.error, /No transcription engine available/);
  assert.equal(fetches.length, 0);
});

test("retry: Azure custom endpoints get deployment URLs and api-key auth", async () => {
  fetches.length = 0;
  const result = await invoke({
    cloudTranscriptionProvider: "custom",
    cloudTranscriptionMode: "byok",
    transcriptionMode: "providers",
    cloudTranscriptionBaseUrl: "https://myres.openai.azure.com",
    cloudTranscriptionModel: "my-deployment",
  });
  assert.equal(result.success, true);
  assert.equal(fetches.length, 1);
  assert.match(fetches[0].url, /myres\.openai\.azure\.com\/openai\/deployments\/my-deployment/);
  assert.equal(fetches[0].init.headers["api-key"], "ck-custom");
  assert.equal(fetches[0].init.headers.Authorization, undefined);
});

test("retry: plain custom endpoints use Bearer auth at the configured URL", async () => {
  fetches.length = 0;
  const result = await invoke({
    cloudTranscriptionProvider: "custom",
    cloudTranscriptionMode: "byok",
    transcriptionMode: "providers",
    cloudTranscriptionBaseUrl: "https://stt.parasail.example.com/v1",
    cloudTranscriptionModel: "parasail-model",
  });
  assert.equal(result.success, true);
  assert.equal(fetches[0].url, "https://stt.parasail.example.com/v1/audio/transcriptions");
  assert.equal(fetches[0].init.headers.Authorization, "Bearer ck-custom");
});

const CUSTOM_SETTINGS = {
  cloudTranscriptionProvider: "custom",
  cloudTranscriptionMode: "byok",
  transcriptionMode: "providers",
  cloudTranscriptionBaseUrl: "https://stt.parasail.example.com/v1",
  cloudTranscriptionModel: "parasail-model",
};

const uploadedPart = () => fetches[0].init.body.get("file");

test("retry: a stored WebM is re-encoded before reaching a custom endpoint", async () => {
  // Without this the renderer-side fix covers fresh dictations only, and every
  // retry of a recording that failed for the container reason fails again.
  fetches.length = 0;
  wavConversions.length = 0;

  const result = await invoke(CUSTOM_SETTINGS);

  assert.equal(result.success, true);
  assert.equal(wavConversions.length, 1, "the stored container must be converted");
  const part = uploadedPart();
  assert.equal(part.name, "audio.wav");
  assert.equal(part.type, "audio/wav");
  assert.equal(part.size, CONVERTED_WAV.length, "the converted bytes are what gets uploaded");
});

test("retry: audio already in WAV is uploaded untouched", async () => {
  fetches.length = 0;
  wavConversions.length = 0;

  const result = await invoke(CUSTOM_SETTINGS, 8);

  assert.equal(result.success, true);
  assert.equal(wavConversions.length, 0, "re-encoding WAV would only cost time");
  assert.equal(uploadedPart().size, WAV_BUFFER.length);
});

test("retry: WAV expansion preserves uploads that fit the provider limit", async (t) => {
  for (const wavSize of [25 * 1024 * 1024, 25 * 1024 * 1024 + 1]) {
    await t.test(`${wavSize} converted bytes`, async () => {
      fetches.length = 0;
      const converted = Buffer.alloc(wavSize);
      WAV_BUFFER.copy(converted);
      convertBehavior = async () => converted;
      try {
        const result = await invoke(CUSTOM_SETTINGS);
        assert.equal(result.success, true);
        const part = uploadedPart();
        const fits = wavSize === 25 * 1024 * 1024;
        assert.equal(part.type, fits ? "audio/wav" : "audio/webm");
        assert.equal(part.name, fits ? "audio.wav" : "audio.webm");
        assert.deepEqual(
          Buffer.from(await part.arrayBuffer()),
          fits ? converted : Buffer.from([1, 2, 3])
        );
      } finally {
        convertBehavior = async () => CONVERTED_WAV;
      }
    });
  }
});

test("retry: built-in providers keep sending the stored container", async () => {
  fetches.length = 0;
  wavConversions.length = 0;

  await invoke({
    cloudTranscriptionProvider: "openai",
    cloudTranscriptionMode: "byok",
    transcriptionMode: "providers",
    cloudTranscriptionModel: "whisper-1",
  });

  assert.equal(wavConversions.length, 0, "only custom endpoints need the re-encode");
  assert.equal(uploadedPart().name, "audio.webm");
});

test("retry: a conversion failure falls open to the stored container", async () => {
  fetches.length = 0;
  wavConversions.length = 0;
  convertBehavior = async () => {
    throw new Error("ffmpeg missing");
  };

  try {
    const result = await invoke(CUSTOM_SETTINGS);
    assert.equal(result.success, true, "a failed re-encode must not fail the retry");
    const part = uploadedPart();
    assert.equal(part.name, "audio.webm");
    assert.equal(part.type, "audio/webm");
  } finally {
    convertBehavior = async () => CONVERTED_WAV;
  }
});

test("retry: a custom URL on Tinfoil's host is refused in the main process", async () => {
  fetches.length = 0;
  const result = await invoke({
    cloudTranscriptionProvider: "custom",
    cloudTranscriptionMode: "byok",
    transcriptionMode: "providers",
    cloudTranscriptionBaseUrl: "https://inference.tinfoil.sh/v1",
  });
  assert.equal(result.success, false);
  assert.match(result.error, /attested main-process proxy/);
  assert.equal(fetches.length, 0);
  assert.equal(tinfoilCalls.length, 0);
});

const PARAKEET_SETTINGS = {
  transcriptionMode: "local",
  useLocalWhisper: true,
  localTranscriptionProvider: "nvidia",
  parakeetModel: "parakeet-tdt-0.6b-v3",
};
const WHISPER_SETTINGS = {
  transcriptionMode: "local",
  useLocalWhisper: true,
  localTranscriptionProvider: "whisper",
  whisperModel: "base",
};

async function withLocalResult(behavior, settings, run) {
  const key = settings === WHISPER_SETTINGS ? "whisper" : "parakeet";
  const original = key === "whisper" ? whisperBehavior : parakeetBehavior;
  if (key === "whisper") whisperBehavior = behavior;
  else parakeetBehavior = behavior;
  textUpdates.length = 0;
  statusUpdates.length = 0;
  try {
    return await run(await invoke(settings));
  } finally {
    if (key === "whisper") whisperBehavior = original;
    else parakeetBehavior = original;
  }
}

test("retry: a clean local decode reports no warning", async () => {
  await withLocalResult(
    async () => ({ success: true, text: "local text" }),
    PARAKEET_SETTINGS,
    (result) => {
      assert.equal(result.success, true);
      assert.equal("warning" in result, false);
      assert.deepEqual(textUpdates, [{ id: 7, text: "local text" }]);
    }
  );
});

test("retry: a truncated Parakeet decode keeps its text and returns the warning", async () => {
  await withLocalResult(
    async () => ({ success: true, text: "first half", warning: "truncated" }),
    PARAKEET_SETTINGS,
    (result) => {
      assert.equal(result.success, true);
      assert.equal(result.warning, "truncated", "the renderer needs it for the partial toast");
      assert.deepEqual(textUpdates, [{ id: 7, text: "first half" }]);
      assert.deepEqual(statusUpdates, [{ id: 7, status: "completed" }]);
    }
  );
});

test("retry: an all-empty Parakeet decode reports the invalid response, not a missing engine", async () => {
  await withLocalResult(
    async () => ({
      success: false,
      error: "invalid_response",
      message: "Transcription engine returned an unexpected response",
    }),
    PARAKEET_SETTINGS,
    (result) => {
      assert.equal(result.success, false);
      assert.equal(result.code, "INVALID_RESPONSE");
      assert.equal(result.messageKey, "controlPanel.history.retryErrors.invalidResponse");
      assert.equal(result.error, "Transcription engine returned an unexpected response");
      assert.equal(textUpdates.length, 0, "a failed retry must leave the row alone");
      assert.equal(statusUpdates.length, 0);
    }
  );
});

test("retry: no speech from a local engine is reported as such", async (t) => {
  for (const [name, settings, failure] of [
    [
      "parakeet",
      PARAKEET_SETTINGS,
      { success: false, code: "NO_SPEECH_DETECTED", message: "No audio detected" },
    ],
    ["whisper", WHISPER_SETTINGS, { success: false, message: "No audio detected" }],
  ]) {
    await t.test(name, () =>
      withLocalResult(
        async () => failure,
        settings,
        (result) => {
          assert.equal(result.success, false);
          assert.equal(result.code, "NO_SPEECH_DETECTED");
          assert.equal(result.messageKey, "notes.upload.noSpeechDetected");
          assert.equal(textUpdates.length, 0);
        }
      )
    );
  }
});

test("retry: an unclassified local failure keeps the engine's own message", async () => {
  await withLocalResult(
    async () => ({ success: false, error: "decode_failed", message: "Decoder crashed" }),
    PARAKEET_SETTINGS,
    (result) => {
      assert.equal(result.success, false);
      assert.equal(result.error, "Decoder crashed");
      assert.equal(result.messageKey, undefined);
    }
  );
});

const CLOUD_SETTINGS = {
  transcriptionMode: "providers",
  cloudTranscriptionMode: "openwhispr",
  cloudTranscriptionProvider: "openai",
};

async function withCloudResponse(t, respond, id, settings = CLOUD_SETTINGS) {
  const originalFetchResponse = fetchResponse;
  const originalSplitBehavior = splitBehavior;
  const originalApiUrl = process.env.OPENWHISPR_API_URL;
  t.after(() => {
    fetchResponse = originalFetchResponse;
    splitBehavior = originalSplitBehavior;
    if (originalApiUrl === undefined) delete process.env.OPENWHISPR_API_URL;
    else process.env.OPENWHISPR_API_URL = originalApiUrl;
  });
  process.env.OPENWHISPR_API_URL = "https://api.openwhispr.test";
  splitBehavior = cloudChunks;
  fetchResponse = (url, init) => {
    const { status, body } = respond(init);
    return { ok: status === 200, status, text: async () => JSON.stringify(body) };
  };
  textUpdates.length = 0;
  return retryHandler({ sender: { window: {} } }, id, settings);
}

const FOURIER_OFFER = {
  optionalBatchModelAccount: "account-a",
  optionalBatchModels: [{ id: "oruk-fourier-2b", languages: ["en"] }],
};

// Main asks for hosted Fourier only while its latest stt-config offers it.
async function answerSttConfig(config, sender = { window: {} }) {
  const originalFetchResponse = fetchResponse;
  const originalApiUrl = process.env.OPENWHISPR_API_URL;
  process.env.OPENWHISPR_API_URL = "https://api.openwhispr.test";
  fetchResponse = () => ({ ok: true, status: 200, json: async () => config });
  try {
    return await handlers.get("get-stt-config")({ sender });
  } finally {
    fetchResponse = originalFetchResponse;
    if (originalApiUrl === undefined) delete process.env.OPENWHISPR_API_URL;
    else process.env.OPENWHISPR_API_URL = originalApiUrl;
    fetches.length = 0;
  }
}

test("English history retries request the selected account's pilot for inline and chunked audio", async (t) => {
  await answerSttConfig(FOURIER_OFFER);
  for (const [id, account, language, expected] of [
    [7, "account-a", "en-US", true],
    [9, "account-a", "en", true],
    [7, "account-b", "en", false],
    [7, "account-a", "auto", false],
    [7, "account-a", "fr", false],
  ]) {
    await t.test(`${account} / ${language} / recording ${id}`, async (sample) => {
      const requests = [];
      const result = await withCloudResponse(
        sample,
        (init) => {
          requests.push(init.body.toString());
          return { status: 200, body: { text: "part" } };
        },
        id,
        { ...CLOUD_SETTINGS, fourierAccount: account, preferredLanguage: language }
      );
      assert.equal(result.success, true);
      assert.equal(requests.length, id === 9 ? 4 : 1);
      for (const request of requests) {
        assert.equal(request.includes('name="model"\r\n\r\noruk-fourier-2b\r\n'), expected);
      }
    });
  }
});

test("a retry asks for no hosted Fourier once stt-config stops offering it", async (t) => {
  for (const [name, config] of [
    ["withdrawn", {}],
    ["managed", { ...FOURIER_OFFER, managed: true }],
    ["another account", { ...FOURIER_OFFER, optionalBatchModelAccount: "account-b" }],
  ]) {
    await t.test(name, async (sample) => {
      await answerSttConfig(config);
      const requests = [];
      const result = await withCloudResponse(
        sample,
        (init) => {
          requests.push(init.body.toString());
          return { status: 200, body: { text: "part" } };
        },
        7,
        { ...CLOUD_SETTINGS, fourierAccount: "account-a", preferredLanguage: "en" }
      );
      assert.equal(result.success, true);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].includes('name="model"'), false);
    });
  }
  // A restored pilot resumes the user's saved opt-in.
  await answerSttConfig(FOURIER_OFFER);
  const requests = [];
  await withCloudResponse(
    t,
    (init) => {
      requests.push(init.body.toString());
      return { status: 200, body: { text: "part" } };
    },
    7,
    { ...CLOUD_SETTINGS, fourierAccount: "account-a", preferredLanguage: "en" }
  );
  assert.equal(requests[0].includes('name="model"\r\n\r\noruk-fourier-2b\r\n'), true);
});

test("retry: switching accounts while routing never uploads the original account's recording", async (t) => {
  const originalAudioRead = fakeThis.audioStorageManager.getAudioBuffer;
  const originalTokenState = tokenState;
  const originalAccountId = fakeThis.databaseManager.activeAccountId;
  t.after(() => {
    fakeThis.audioStorageManager.getAudioBuffer = originalAudioRead;
    tokenState = originalTokenState;
    fakeThis.databaseManager.activeAccountId = originalAccountId;
  });
  fakeThis.databaseManager.activeAccountId = "account-a";
  fakeThis.audioStorageManager.getAudioBuffer = (id) => {
    const audio = originalAudioRead(id);
    queueMicrotask(() => {
      tokenState = { token: "token-b", generation: tokenState.generation + 1 };
      fakeThis.databaseManager.activeAccountId = "account-b";
    });
    return audio;
  };
  fetches.length = 0;
  statusUpdates.length = 0;

  const result = await withCloudResponse(t, () => ({ status: 200, body: { text: "A's text" } }), 8);

  assert.equal(result.success, false);
  assert.equal(result.code, "AUTH_CONTEXT_CHANGED");
  assert.deepEqual(fetches, [], "B's credential must never upload A's saved audio");
  assert.deepEqual(textUpdates, []);
  assert.deepEqual(statusUpdates, []);
});

test("retry: a decode completed after an account change leaves the original row alone", async (t) => {
  const originalAccountId = fakeThis.databaseManager.activeAccountId;
  t.after(() => {
    fakeThis.databaseManager.activeAccountId = originalAccountId;
  });
  fakeThis.databaseManager.activeAccountId = "account-a";
  await withLocalResult(
    async () => {
      fakeThis.databaseManager.activeAccountId = "account-b";
      return { success: true, text: "A's decoded text" };
    },
    PARAKEET_SETTINGS,
    (result) => {
      assert.equal(result.success, false);
      assert.equal(result.code, "AUTH_CONTEXT_CHANGED");
      assert.deepEqual(textUpdates, []);
      assert.deepEqual(statusUpdates, []);
    }
  );
});

test("retry: a token rotated for the same account mid-decode still saves the result", async (t) => {
  const originalTokenState = tokenState;
  const originalAccountId = fakeThis.databaseManager.activeAccountId;
  t.after(() => {
    tokenState = originalTokenState;
    fakeThis.databaseManager.activeAccountId = originalAccountId;
  });
  fakeThis.databaseManager.activeAccountId = "account-a";
  await withLocalResult(
    async () => {
      tokenState = { token: "token-a-rotated", generation: tokenState.generation + 1 };
      return { success: true, text: "decoded across the rotation" };
    },
    PARAKEET_SETTINGS,
    (result) => {
      assert.equal(result.success, true);
      assert.deepEqual(textUpdates, [{ id: 7, text: "decoded across the rotation" }]);
    }
  );
});

test("retry: a queued completion does not broadcast to the next account", async (t) => {
  await new Promise(setImmediate);
  const originalAccountId = fakeThis.databaseManager.activeAccountId;
  t.after(() => {
    fakeThis.databaseManager.activeAccountId = originalAccountId;
  });
  fakeThis.databaseManager.activeAccountId = "account-a";
  broadcasts.length = 0;

  const result = await invoke(PARAKEET_SETTINGS);
  assert.equal(result.success, true);
  fakeThis.databaseManager.activeAccountId = "account-b";
  await new Promise(setImmediate);

  assert.deepEqual(
    broadcasts.filter(([channel]) => channel === "transcription-updated"),
    [],
    "the queued A result cannot reach B's renderer"
  );
});

test("retry: no speech from OpenWhispr Cloud is translated like a local engine's", async (t) => {
  const result = await withCloudResponse(
    t,
    () => ({
      status: 422,
      body: { code: "NO_SPEECH_DETECTED", error: "No speech detected in audio" },
    }),
    7
  );
  assert.equal(result.success, false);
  assert.equal(result.code, "NO_SPEECH_DETECTED");
  assert.equal(result.messageKey, "notes.upload.noSpeechDetected");
  assert.equal(textUpdates.length, 0);
});

test("retry: OpenWhispr Cloud out of reach is worded, not shown as net::ERR_*", async (t) => {
  const result = await withCloudResponse(
    t,
    () => {
      throw new Error("net::ERR_NAME_NOT_RESOLVED");
    },
    7
  );
  assert.equal(result.success, false);
  assert.equal(result.code, "PROVIDER_UNREACHABLE");
  assert.equal(result.messageKey, "providerErrors.unreachable");
  assert.deepEqual(result.messageParams, { provider: "OpenWhispr" });
  assert.equal(textUpdates.length, 0);
});

test("retry: an empty answer from a BYOK engine is no speech, not a missing engine", async (t) => {
  const originalFetchResponse = fetchResponse;
  const originalCortiBehavior = cortiBehavior;
  t.after(() => {
    fetchResponse = originalFetchResponse;
    cortiBehavior = originalCortiBehavior;
  });
  fetchResponse = () => ({ ok: true, status: 200, json: async () => ({ text: "" }) });
  cortiBehavior = async () => ({ text: "" });
  for (const [name, settings] of [
    ["custom", CUSTOM_SETTINGS],
    [
      "corti",
      {
        cloudTranscriptionProvider: "corti",
        cloudTranscriptionMode: "byok",
        transcriptionMode: "providers",
      },
    ],
  ]) {
    textUpdates.length = 0;
    const result = await invoke(settings);
    assert.equal(result.success, false, name);
    assert.equal(result.code, "NO_SPEECH_DETECTED", name);
    assert.equal(result.messageKey, "notes.upload.noSpeechDetected", name);
    assert.equal(textUpdates.length, 0, name);
  }
});

test("retry: Scribe's [pause] for silence is no speech, not a transcript", async (t) => {
  const originalFetchResponse = fetchResponse;
  t.after(() => {
    fetchResponse = originalFetchResponse;
  });
  fetchResponse = () => ({ ok: true, status: 200, json: async () => ({ text: "[pause]" }) });
  textUpdates.length = 0;
  const result = await invoke({
    cloudTranscriptionProvider: "openrouter",
    cloudTranscriptionModel: "elevenlabs/scribe-v2",
    cloudTranscriptionMode: "byok",
    transcriptionMode: "providers",
  });
  assert.equal(result.success, false);
  assert.equal(result.code, "NO_SPEECH_DETECTED");
  assert.equal(textUpdates.length, 0);
});

const ELEVENLABS_SETTINGS = {
  cloudTranscriptionProvider: "elevenlabs",
  cloudTranscriptionModel: "scribe_v3",
  cloudTranscriptionMode: "byok",
  transcriptionMode: "providers",
  preferredLanguage: "de",
};
const {
  ELEVENLABS_KEYTERM_REFUSALS,
  ELEVENLABS_AUDIO_TOO_SHORT,
} = require("./harness/elevenLabsAnswers");

test("retry: ElevenLabs gets the recording at its own endpoint, with the job's abort signal", async () => {
  fetches.length = 0;
  const result = await invoke(ELEVENLABS_SETTINGS);
  assert.equal(result.success, true);
  assert.equal(fetches.length, 1);
  assert.equal(fetches[0].url, "https://api.elevenlabs.io/v1/speech-to-text");
  assert.deepEqual(fetches[0].init.headers, { "xi-api-key": "xi-elevenlabs" });
  assert.equal(fetches[0].init.body.get("model_id"), "scribe_v3");
  assert.equal(fetches[0].init.body.get("language_code"), "de");
  assert.ok(fetches[0].init.signal instanceof AbortSignal);
});

test("ElevenLabs dictation cancellation stops only the sender's request before a keyterm retry", async (t) => {
  const { deferred } = require("./harness/deferred");
  const response = deferred();
  const previous = fetchResponse;
  t.after(() => {
    fetchResponse = previous;
    response.resolve();
  });
  fetches.length = 0;
  fetchResponse = async () => {
    await response.promise;
    return Response.json(ELEVENLABS_KEYTERM_REFUSALS[0], { status: 400 });
  };

  const sender = { id: 17 };
  const pending = handlers.get("proxy-elevenlabs-transcription")(
    { sender },
    { audioBuffer: new ArrayBuffer(4), keyterms: ["OpenWhispr"] }
  );
  await until(() => fetches.length === 1);
  const { signal } = fetches[0].init;
  eventHandlers.get("cloud-transcribe-cancel")({ sender: { id: 18 } });
  assert.equal(signal.aborted, false);
  eventHandlers.get("cloud-transcribe-cancel")({ sender });
  response.resolve();
  const result = await pending;
  assert.equal(signal.aborted, true);
  assert.equal(result.code, "TRANSCRIPTION_CANCELLED");
  assert.equal(fetches.length, 1);
});

test("a dictation cancelled while policy is loading never reaches ElevenLabs", async (t) => {
  const { deferred } = require("./harness/deferred");
  const lookup = deferred();
  const previousToken = tokenState;
  t.after(async () => {
    lookup.resolve();
    policyLookupGate = null;
    tokenState = previousToken;
    await fakeThis.refreshEffectivePolicy();
  });
  policyLookupGate = lookup.promise;
  tokenState = { ...tokenState, generation: tokenState.generation + 1 };
  const refreshing = fakeThis.refreshEffectivePolicy();
  assert.equal(fakeThis.effectivePolicyManager.getCurrent().status, "loading");
  const sender = { id: 17 };
  fetches.length = 0;
  const pending = handlers.get("proxy-elevenlabs-transcription")(
    { sender },
    { audioBuffer: new ArrayBuffer(4) }
  );
  eventHandlers.get("cloud-transcribe-cancel")({ sender });
  lookup.resolve();
  await refreshing;
  assert.equal((await pending).code, "TRANSCRIPTION_CANCELLED");
  assert.equal(fetches.length, 0);
});

test("retry: a recording over the upload cap still goes to ElevenLabs", async (t) => {
  const originalAudioRead = fakeThis.audioStorageManager.getAudioBuffer;
  t.after(() => {
    fakeThis.audioStorageManager.getAudioBuffer = originalAudioRead;
  });
  // Dictation sends a recording of any length, so its retry must too.
  fakeThis.audioStorageManager.getAudioBuffer = () => Buffer.alloc(26 * 1024 * 1024);
  fetches.length = 0;
  const result = await invoke(ELEVENLABS_SETTINGS);
  assert.equal(result.success, true);
  assert.equal(fetches.length, 1);
});

test("retry: a chunked cloud retry that lost a chunk saves the rest and returns the warning", async (t) => {
  const result = await withCloudResponse(
    t,
    (init) =>
      init.body.includes("chunk-001.mp3")
        ? { status: 400, body: { error: "Bad chunk" } }
        : { status: 200, body: { text: "part" } },
    9
  );
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.warning, "1 of 4 chunks failed");
  assert.equal(textUpdates.length, 1);
  assert.match(textUpdates[0].text, /part/);
});

test("retry: a long recording whose pieces never reach OpenWhispr Cloud is worded", async (t) => {
  const result = await withCloudResponse(
    t,
    () => {
      throw new Error("net::ERR_INTERNET_DISCONNECTED");
    },
    9
  );
  assert.equal(result.success, false);
  assert.equal(result.code, "PROVIDER_UNREACHABLE");
  assert.equal(result.messageKey, "providerErrors.unreachable");
  assert.deepEqual(result.messageParams, { provider: "OpenWhispr" });
  assert.equal(textUpdates.length, 0);
});

test("retry: a long recording the cloud answered with errors is not called out of reach", async (t) => {
  const result = await withCloudResponse(
    t,
    (init) => {
      if (init.body.includes("chunk-001.mp3")) throw new Error("net::ERR_INTERNET_DISCONNECTED");
      return { status: 400, body: { error: "Bad chunk" } };
    },
    9
  );
  assert.equal(result.success, false);
  assert.notEqual(result.code, "PROVIDER_UNREACHABLE");
  assert.equal(result.messageKey, undefined);
  assert.match(result.error, /All chunks failed/);
});

test("retry: a clean chunked cloud retry reports no warning", async (t) => {
  const result = await withCloudResponse(t, () => ({ status: 200, body: { text: "part" } }), 9);
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal("warning" in result, false);
});

test("retry: mistral goes to Mistral with x-api-key", async () => {
  fetches.length = 0;
  const result = await invoke({
    cloudTranscriptionProvider: "mistral",
    cloudTranscriptionMode: "byok",
    transcriptionMode: "providers",
  });
  assert.equal(result.success, true);
  assert.match(fetches[0].url, /api\.mistral\.ai/);
  assert.equal(fetches[0].init.headers["x-api-key"], "mk-mistral");
});

test("retry: openrouter goes to OpenRouter with the OpenRouter key", async () => {
  fetches.length = 0;
  const result = await invoke({
    cloudTranscriptionProvider: "openrouter",
    cloudTranscriptionModel: "openai/gpt-transcribe",
    cloudTranscriptionMode: "byok",
    transcriptionMode: "providers",
  });
  assert.equal(result.success, true);
  assert.equal(fetches[0].url, "https://openrouter.ai/api/v1/audio/transcriptions");
  assert.equal(fetches[0].init.headers.Authorization, "Bearer ork-openrouter");
});

const ASSEMBLYAI_DICTATION = {
  cloudTranscriptionProvider: "assemblyai",
  cloudTranscriptionModel: "dictation",
  cloudTranscriptionMode: "byok",
  transcriptionMode: "providers",
};
const dictationResponse = (body) => () => ({
  ok: true,
  status: 200,
  json: async () => body,
  text: async () => JSON.stringify(body),
});
const defaultFetchResponse = fetchResponse;

test("retry: AssemblyAI Dictation goes to the Dictation API and hands back its rewrite", async () => {
  fetches.length = 0;
  textUpdates.length = 0;
  fetchResponse = dictationResponse({ text: "um hello there", llm_response: "Hello there." });
  try {
    const result = await invoke({ ...ASSEMBLYAI_DICTATION, preferredLanguage: "es" });
    assert.equal(result.success, true);
    assert.equal(fetches.length, 1);
    assert.equal(fetches[0].url, "https://dictation.assemblyai.com/v1/transcribe");
    assert.deepEqual(fetches[0].init.headers, { Authorization: "aai-assemblyai" });
    const body = fetches[0].init.body;
    assert.deepEqual(JSON.parse(await body.get("config").text()), { language_codes: ["es"] });
    assert.equal(body.get("audio").type, "audio/webm");
    // The row keeps the verbatim transcript; the renderer decides whether the rewrite stands in.
    assert.deepEqual(textUpdates, [{ id: 7, text: "um hello there" }]);
    assert.equal(result.cleanedText, "Hello there.");
  } finally {
    fetchResponse = defaultFetchResponse;
  }
});

test("retry: the dictation language is the recognition language and dictionary hints go along", async (t) => {
  const keyterms = ["Quetzalcóatl", "Amaya"];
  t.after(() => {
    fetchResponse = defaultFetchResponse;
  });
  fetchResponse = dictationResponse({ text: "hola" });
  for (const [preferredLanguage, expected] of [
    ["en-US", ["en"]],
    ["es-MX", ["es"]],
    ["auto", undefined],
  ]) {
    fetches.length = 0;
    const result = await invoke({ ...ASSEMBLYAI_DICTATION, preferredLanguage, keyterms });
    assert.equal(result.success, true);
    assert.equal(fetches.length, 1);
    const config = JSON.parse(await fetches[0].init.body.get("config").text());
    assert.deepEqual(config.language_codes, expected);
    assert.deepEqual(config.keyterms_prompt, keyterms);
  }
});

test("retry: AssemblyAI's realtime models still fail closed", async () => {
  fetches.length = 0;
  const result = await invoke({ ...ASSEMBLYAI_DICTATION, cloudTranscriptionModel: "" });
  assert.equal(result.success, false);
  assert.equal(result.code, "STREAMING_ONLY_PROVIDER");
  assert.equal(fetches.length, 0);
});

test("retry: a missing AssemblyAI key is a classified error", async () => {
  fetches.length = 0;
  const originalGetKey = fakeThis.environmentManager.getAssemblyAIKey;
  fakeThis.environmentManager.getAssemblyAIKey = () => "";
  try {
    const result = await invoke(ASSEMBLYAI_DICTATION);
    assert.equal(result.success, false);
    assert.equal(result.code, "API_KEY_MISSING");
    assert.deepEqual(result.messageParams, { provider: "AssemblyAI" });
    assert.equal(fetches.length, 0);
  } finally {
    fakeThis.environmentManager.getAssemblyAIKey = originalGetKey;
  }
});

test("retry: a missing BYOK key on the generic provider branch is a classified error", async () => {
  fetches.length = 0;
  const originalGetMistralKey = fakeThis.environmentManager.getMistralKey;
  fakeThis.environmentManager.getMistralKey = () => "";
  try {
    const result = await invoke({
      cloudTranscriptionProvider: "mistral",
      cloudTranscriptionMode: "byok",
      transcriptionMode: "providers",
    });
    assert.equal(result.success, false);
    assert.equal(result.code, "API_KEY_MISSING");
    assert.equal(result.messageKey, "hooks.audioRecording.errorDescriptions.providerKeyMissing");
    assert.deepEqual(result.messageParams, { provider: "Mistral" });
    assert.equal(fetches.length, 0, "a missing key must fail before any request is sent");
  } finally {
    fakeThis.environmentManager.getMistralKey = originalGetMistralKey;
  }
});

test("retry: missing Corti credentials are a classified error", async () => {
  fetches.length = 0;
  const cortiCallsBefore = cortiCalls.length;
  const originalGetCortiClientId = fakeThis.environmentManager.getCortiClientId;
  fakeThis.environmentManager.getCortiClientId = () => "";
  try {
    const result = await invoke({
      cloudTranscriptionProvider: "corti",
      cloudTranscriptionMode: "byok",
      transcriptionMode: "providers",
      cortiEnvironment: "eu",
      cortiTenant: "acme",
    });
    assert.equal(result.success, false);
    assert.equal(result.code, "API_KEY_MISSING");
    assert.equal(result.messageKey, "hooks.audioRecording.errorDescriptions.providerKeyMissing");
    assert.deepEqual(result.messageParams, { provider: "Corti" });
    assert.equal(
      cortiCalls.length,
      cortiCallsBefore,
      "a missing credential must fail before calling Corti"
    );
  } finally {
    fakeThis.environmentManager.getCortiClientId = originalGetCortiClientId;
  }
});

test("proxy-corti-transcription: missing credentials are a classified error", async () => {
  const fn = handlers.get("proxy-corti-transcription");
  assert.ok(fn, "proxy-corti-transcription must be registered");
  const cortiCallsBefore = cortiCalls.length;
  const originalGetCortiClientId = fakeThis.environmentManager.getCortiClientId;
  fakeThis.environmentManager.getCortiClientId = () => "";
  try {
    const result = await fn({ sender: {} }, { audioBuffer: new ArrayBuffer(4) });
    assert.equal(result.code, "API_KEY_MISSING");
    assert.equal(result.messageKey, "hooks.audioRecording.errorDescriptions.providerKeyMissing");
    assert.deepEqual(result.messageParams, { provider: "Corti" });
    assert.equal(
      cortiCalls.length,
      cortiCallsBefore,
      "a missing credential must fail before calling Corti"
    );
  } finally {
    fakeThis.environmentManager.getCortiClientId = originalGetCortiClientId;
  }
});

test("proxy transcription handlers resolve to structured errors instead of rejecting", async () => {
  fetchResponse = () => ({
    ok: false,
    status: 401,
    text: async () => "unauthorized",
    json: async () => ({}),
  });
  cortiBehavior = async () => {
    const err = new Error("Corti API Error: 401");
    err.code = "INVALID_KEY";
    throw err;
  };
  try {
    for (const channel of [
      "proxy-mistral-transcription",
      "proxy-xai-transcription",
      "proxy-assemblyai-transcription",
      "proxy-corti-transcription",
      "proxy-elevenlabs-transcription",
    ]) {
      const fn = handlers.get(channel);
      assert.ok(fn, `${channel} must be registered`);
      const result = await fn({ sender: {} }, { audioBuffer: new ArrayBuffer(4) });
      assert.equal(typeof result.error, "string", channel);
    }
  } finally {
    cortiBehavior = async () => ({ text: "corti text" });
    fetchResponse = () => ({
      ok: true,
      status: 200,
      json: async () => ({ text: "transcribed" }),
      text: async () => JSON.stringify({ text: "transcribed" }),
    });
  }
});

test("Sarvam history retries use the selected output mode", async (t) => {
  if (!require("../../src/helpers/ffmpegUtils").getFFmpegPath())
    return t.skip("ffmpeg unavailable");
  const { pcm16ToWav } = require("../../src/utils/audioUtils");
  const wav = pcm16ToWav(Buffer.alloc(32000));
  t.mock.method(fakeThis.audioStorageManager, "getAudioBuffer", () => wav);
  const previousResponse = fetchResponse;
  t.after(() => {
    fetchResponse = previousResponse;
  });
  fetchResponse = () => Response.json({ transcript: "कल meeting है" });
  fetches.length = 0;

  const retry = await invoke({
    cloudTranscriptionProvider: "sarvam",
    cloudTranscriptionModel: "saaras:v3",
    cloudTranscriptionMode: "byok",
    transcriptionMode: "providers",
    sarvamMode: "verbatim",
    preferredLanguage: "ta",
    keyterms: ["OpenWhispr"],
  });
  assert.equal(retry.success, true);
  assert.equal(fetches.length, 1);
  for (const { url, init } of fetches) {
    assert.equal(url, "https://api.sarvam.ai/speech-to-text");
    assert.equal(init.headers["api-subscription-key"], "saved-sarvam-key");
  }
  const fields = ({ init: { body } }) =>
    ["model", "mode", "language_code", "keyterms"].map((field) => body.get(field));
  assert.deepEqual(fetches.map(fields), [["saaras:v3", "verbatim", "ta-IN", null]]);
});

test("a partial Sarvam history retry saves the surviving text and reports the missing audio", async (t) => {
  if (!require("../../src/helpers/ffmpegUtils").getFFmpegPath())
    return t.skip("ffmpeg unavailable");
  const { pcm16ToWav } = require("../../src/utils/audioUtils");
  const wav = pcm16ToWav(Buffer.alloc(61 * 32000));
  t.mock.method(fakeThis.audioStorageManager, "getAudioBuffer", () => wav);
  const previousResponse = fetchResponse;
  t.after(() => {
    fetchResponse = previousResponse;
  });
  const replies = [
    Response.json({ transcript: "First." }),
    Response.json({ transcript: "Second." }),
    Response.json({ error: { code: "invalid_request_error" } }, { status: 400 }),
  ];
  fetchResponse = () => replies.shift();
  const result = await invoke({
    cloudTranscriptionProvider: "sarvam",
    cloudTranscriptionMode: "byok",
    transcriptionMode: "providers",
  });
  assert.equal(result.success, true);
  assert.equal(textUpdates.at(-1).text, "First. Second. [missing audio 0:58-1:01]");
  assert.equal(result.warning, "1 of 3 chunks failed");
});

test("silent Sarvam retries report no speech", async (t) => {
  if (!require("../../src/helpers/ffmpegUtils").getFFmpegPath())
    return t.skip("ffmpeg unavailable");
  const { pcm16ToWav } = require("../../src/utils/audioUtils");
  const wav = pcm16ToWav(Buffer.alloc(32000));
  t.mock.method(fakeThis.audioStorageManager, "getAudioBuffer", () => wav);
  const previousResponse = fetchResponse;
  t.after(() => {
    fetchResponse = previousResponse;
  });
  fetchResponse = () => Response.json({ transcript: " " });

  const retry = await invoke({
    cloudTranscriptionProvider: "sarvam",
    cloudTranscriptionMode: "byok",
    transcriptionMode: "providers",
  });
  assert.equal(retry.success, false);
  assert.equal(retry.code, "NO_SPEECH_DETECTED");
});

const whisperResponse = {
  text: "Send the report today. Thanks!",
  segments: [
    { text: "Send the report", no_speech_prob: 0.01, avg_logprob: -0.2 },
    { text: "today.", no_speech_prob: 0.01, avg_logprob: -0.2 },
    { text: "Thanks!", no_speech_prob: 0.99, avg_logprob: -1.5 },
  ],
};

function mockWhisperResponse(t, body = whisperResponse) {
  const original = fetchResponse;
  t.after(() => {
    fetchResponse = original;
  });
  fetchResponse = () => new Response(JSON.stringify(body));
}

test("retry: Groq writes only the retained dictation to both history fields", async (t) => {
  mockWhisperResponse(t);
  const update = t.mock.method(fakeThis.databaseManager, "updateTranscriptionText");
  const result = await invoke({
    cloudTranscriptionMode: "byok",
    cloudTranscriptionProvider: "groq",
    cloudTranscriptionModel: "whisper-large-v3",
    transcriptionMode: "providers",
    preferredLanguage: "brx",
  });
  assert.equal(result.success, true);
  assert.equal(fetches.at(-1).init.body.get("response_format"), "verbose_json");
  assert.equal(fetches.at(-1).init.body.get("language"), null);
  assert.deepEqual(update.mock.calls[0].arguments, [
    7,
    "Send the report today.",
    "Send the report today.",
  ]);
});

const assemblyAiSurfaces = {
  dictation: () =>
    handlers.get("proxy-assemblyai-transcription")(
      { sender: {} },
      { audioBuffer: new Uint8Array([1]) }
    ),
  retry: () => invoke(ASSEMBLYAI_DICTATION),
};

test("AssemblyAI Dictation requires permission for transcription and its built-in LLM on every surface", async (t) => {
  t.after(async () => {
    policySnapshot = { success: true, managed: false };
    fetchResponse = defaultFetchResponse;
    await fakeThis.refreshEffectivePolicy();
  });
  fetchResponse = dictationResponse({ text: "verbatim", llm_response: "Rewritten." });
  for (const [name, run] of Object.entries(assemblyAiSurfaces)) {
    await t.test(name, async () => {
      const policy = require("../../src/helpers/managedDevicePolicy").defaultDevicePolicy();
      policySnapshot = { success: true, managed: true, policy };
      for (const [sttProviders, llmModes, llmProviders, allowed] of [
        [["assemblyai"], ["local"], ["assemblyai"], false],
        [["assemblyai"], ["providers"], ["openai"], false],
        [["openai"], ["providers"], ["assemblyai"], false],
        [["assemblyai"], ["providers"], ["assemblyai"], true],
      ]) {
        policy.transcription.allowedByokProviders = sttProviders;
        policy.llm.allowedModes = llmModes;
        policy.llm.allowedByokProviders = llmProviders;
        await fakeThis.refreshEffectivePolicy();
        fetches.length = 0;
        const result = await run();
        assert.equal(fetches.length, allowed ? 1 : 0);
        if (allowed) assert.ok(result.success || result.text);
        else assert.equal(result.success, false);
      }
    });
  }
});

test("an enforced enterprise cleanup scope prevents AssemblyAI uploads, including verbatim voice takes", async (t) => {
  const workspaceId = "workspace-cleanup";
  fakeThis.databaseManager.activeWorkspaceId = workspaceId;
  t.after(() => {
    delete fakeThis.databaseManager.activeWorkspaceId;
  });
  const resolve = t.mock.method(
    fakeThis.enterpriseIdentityManager,
    "resolveProvider",
    async (request) => {
      assert.equal(request.workspaceId, workspaceId);
      assert.equal(request.inferenceScope, "dictationCleanup");
      assert.equal(request.setupMode, "manual");
      return { managed: true };
    }
  );
  for (const run of Object.values(assemblyAiSurfaces)) {
    fetches.length = 0;
    const result = await run();
    assert.equal(result.code, "PROVIDER_POLICY_CONFLICT");
    assert.equal(fetches.length, 0);
  }
  assert.equal(resolve.mock.callCount(), 3);
});

test("a verified non-enterprise workspace can still upload after its enterprise binding retires", async (t) => {
  fakeThis.databaseManager.activeWorkspaceId = "workspace-personal";
  t.after(() => {
    delete fakeThis.databaseManager.activeWorkspaceId;
    fetchResponse = defaultFetchResponse;
  });
  const resolve = t.mock.method(fakeThis.enterpriseIdentityManager, "resolveProvider", async () => {
    fakeThis._retireEnterpriseAudio();
    throw Object.assign(new Error("Enterprise subscription required"), {
      code: "ENTERPRISE_REQUIRED",
    });
  });
  fetchResponse = dictationResponse({ text: "verbatim", llm_response: "Rewritten." });
  fetches.length = 0;
  const result = await assemblyAiSurfaces.dictation();
  assert.equal(result.text, "verbatim");
  assert.equal(fetches.length, 1);
  assert.equal(fetches[0].init.signal.aborted, false);
  assert.equal((await assemblyAiSurfaces.retry()).success, true);
  assert.equal(resolve.mock.callCount(), 1);
});

test("canceling a live AssemblyAI request during authorization prevents its upload", async (t) => {
  const { deferred } = require("./harness/deferred");
  const started = deferred();
  const finish = deferred();
  const sender = { id: 42 };
  fakeThis.databaseManager.activeWorkspaceId = "cancel-during-lookup";
  t.after(() => {
    delete fakeThis.databaseManager.activeWorkspaceId;
  });
  t.mock.method(fakeThis.enterpriseIdentityManager, "resolveProvider", async () => {
    started.resolve();
    await finish.promise;
    return { managed: false };
  });
  fetches.length = 0;
  const pending = handlers.get("proxy-assemblyai-transcription")(
    { sender },
    {
      audioBuffer: new Uint8Array([1]),
    }
  );
  await started.promise;
  eventHandlers.get("cloud-transcribe-cancel")({ sender });
  finish.resolve();
  assert.equal((await pending).code, "TRANSCRIPTION_CANCELLED");
  assert.equal(fetches.length, 0);
});

for (const [provider, name] of [
  ["assemblyai", "AssemblyAI"],
  ["sarvam", "Sarvam"],
]) {
  test(`live ${name} cancellation affects only the sending window and rejects a late provider result`, async (t) => {
    if (provider === "sarvam" && !require("../../src/helpers/ffmpegUtils").getFFmpegPath())
      return t.skip("ffmpeg unavailable");
    const { deferred } = require("./harness/deferred");
    const started = deferred();
    const finish = deferred();
    const sender = { id: 42 };
    t.after(() => {
      fetchResponse = defaultFetchResponse;
    });
    fetchResponse = async (_url, init) => {
      started.resolve(init.signal);
      await finish.promise;
      return provider === "sarvam"
        ? Response.json({ transcript: "late transcript" })
        : dictationResponse({ text: "late transcript" })();
    };
    const pending = handlers.get(`proxy-${provider}-transcription`)(
      { sender },
      {
        audioBuffer:
          provider === "sarvam"
            ? require("../../src/utils/audioUtils").pcm16ToWav(Buffer.alloc(32000))
            : new Uint8Array([1]),
      }
    );
    const signal = await started.promise;
    eventHandlers.get("cloud-transcribe-cancel")({ sender: { id: 43 } });
    assert.equal(signal.aborted, false);
    eventHandlers.get("cloud-transcribe-cancel")({ sender: { id: sender.id } });
    finish.resolve();
    assert.equal(signal.aborted, true);
    assert.equal((await pending).code, "TRANSCRIPTION_CANCELLED");
  });
}

test("switching personal workspaces aborts an AssemblyAI upload and discards a late body", async (t) => {
  const { deferred } = require("./harness/deferred");
  const started = deferred();
  const finish = deferred();
  const db = fakeThis.databaseManager;
  db.activeWorkspaceId = "personal-during-upload";
  db.setActiveWorkspaceScope = ({ activeWorkspaceId }) => {
    db.activeWorkspaceId = activeWorkspaceId;
  };
  t.after(() => {
    delete db.activeWorkspaceId;
    delete db.setActiveWorkspaceScope;
    fetchResponse = defaultFetchResponse;
  });
  t.mock.method(fakeThis.enterpriseIdentityManager, "resolveProvider", async () => {
    throw Object.assign(new Error("Enterprise subscription required"), {
      code: "ENTERPRISE_REQUIRED",
    });
  });
  fetchResponse = (_url, init) => ({
    ok: true,
    json: async () => {
      started.resolve(init.signal);
      await finish.promise;
      return { text: "stale text", llm_response: "Stale rewrite." };
    },
  });
  textUpdates.length = 0;
  const pending = assemblyAiSurfaces.retry();
  const signal = await started.promise;
  const setWorkspace = handlers.get("set-active-workspace-scope");
  assert.equal(setWorkspace({}, { activeWorkspaceId: db.activeWorkspaceId }).success, true);
  assert.equal(signal.aborted, false);
  assert.equal(setWorkspace({}, { activeWorkspaceId: "enterprise-after-switch" }).success, true);
  finish.resolve();
  assert.equal((await pending).code, "MANAGED_CONFIG_CHANGED");
  assert.equal(signal.aborted, true);
  assert.deepEqual(textUpdates, []);
});

for (const surface of ["dictation", "retry"]) {
  for (const measured of [true, false]) {
    test(`AssemblyAI ${surface} recovers a long ${measured ? "measured" : "unmeasured"} recording`, async (t) => {
      const previous = { fetchResponse, splitBehavior };
      const row = fakeThis.databaseManager.getTranscriptionById(7);
      const oldDuration = row.audio_duration_ms;
      t.after(() => {
        ({ fetchResponse, splitBehavior } = previous);
        row.audio_duration_ms = oldDuration;
      });
      const original = fakeThis.audioStorageManager.getAudioBuffer(7);
      row.audio_duration_ms = measured ? 1_201_000 : null;
      splitBehavior = async (input, output) => {
        assert.deepEqual(fs.readFileSync(input), original);
        return piecesOf(2)(input, output);
      };
      const types = [];
      fetchResponse = async (_url, init) => {
        const audio = init.body.get("audio");
        types.push(audio.type);
        if (audio.type === "audio/webm") return new Response("Audio Too Large", { status: 413 });
        const config = JSON.parse(await init.body.get("config").text());
        assert.deepEqual(config, { language_codes: ["es"], keyterms_prompt: ["Amaya"] });
        const bytes = new Uint8Array(await audio.arrayBuffer());
        return dictationResponse({ text: `part ${bytes[0]}`, llm_response: "Chunk rewrite." })();
      };
      textUpdates.length = 0;
      splitCalls.length = 0;
      const result =
        surface === "dictation"
          ? await handlers.get("proxy-assemblyai-transcription")(
              { sender: { id: 45 } },
              {
                audioBuffer: original,
                mimeType: "audio/webm",
                language: "es",
                keyterms: ["Amaya"],
                durationSeconds: measured ? 1201 : undefined,
              }
            )
          : await invoke({ ...ASSEMBLYAI_DICTATION, preferredLanguage: "es", keyterms: ["Amaya"] });
      if (surface === "dictation") assert.equal(result.text, "part 0 part 1");
      else {
        assert.equal(result.success, true);
        assert.deepEqual(textUpdates, [{ id: 7, text: "part 0 part 1" }]);
      }
      assert.equal(result.cleanedText, undefined);
      assert.deepEqual(types, [...(measured ? [] : ["audio/webm"]), "audio/mpeg", "audio/mpeg"]);
      assert.equal(splitCalls.length, 1);
      assert.equal(fs.existsSync(splitCalls[0].outputDir), false);
    });
  }
}

function setupDictationWorkspaceSwitch(t) {
  const database = fakeThis.databaseManager;
  const originalToken = tokenState;
  const { deferred } = require("./harness/deferred");
  const lookup = deferred();
  database.activeWorkspaceId = "original-workspace";
  database.setActiveWorkspaceScope = ({ activeWorkspaceId }) => {
    database.activeWorkspaceId = activeWorkspaceId;
  };
  t.after(async () => {
    delete database.activeWorkspaceId;
    delete database.setActiveWorkspaceScope;
    tokenState = originalToken;
    policyLookupGate = null;
    lookup.resolve();
    fetchResponse = defaultFetchResponse;
    await fakeThis.refreshEffectivePolicy();
  });
  t.mock.method(fakeThis.enterpriseIdentityManager, "resolveProvider", async () => {
    throw Object.assign(new Error("Personal workspace"), { code: "ENTERPRISE_REQUIRED" });
  });
  return {
    holdPolicy() {
      policyLookupGate = lookup.promise;
      tokenState = { ...tokenState, generation: tokenState.generation + 1 };
      void fakeThis.refreshEffectivePolicy();
      assert.equal(fakeThis.effectivePolicyManager.getCurrent().status, "loading");
    },
    switchWorkspace(activeWorkspaceId) {
      const result = handlers.get("set-active-workspace-scope")({}, { activeWorkspaceId });
      assert.equal(result.success, true);
    },
    releasePolicy: lookup.resolve,
  };
}

test("AssemblyAI work keeps its original workspace while dispatch and routing wait", async (t) => {
  const workspace = setupDictationWorkspaceSwitch(t);
  fetchResponse = dictationResponse({ text: "text from the previous workspace" });
  fetches.length = 0;
  workspace.holdPolicy();
  const requests = Object.values(assemblyAiSurfaces).map((run) => run());
  workspace.switchWorkspace("next-workspace");
  workspace.switchWorkspace("original-workspace");
  workspace.releasePolicy();
  for (const result of await Promise.all(requests)) {
    assert.equal(result.code, "MANAGED_CONFIG_CHANGED");
  }
  assert.equal(fetches.length, 0);
});

test("AssemblyAI checks the dispatch workspace against the database before upload", async (t) => {
  const workspace = setupDictationWorkspaceSwitch(t);
  fetches.length = 0;
  workspace.holdPolicy();
  const pending = assemblyAiSurfaces.dictation();
  fakeThis.databaseManager.activeWorkspaceId = "restored-workspace";
  workspace.releasePolicy();
  assert.equal((await pending).code, "MANAGED_CONFIG_CHANGED");
  assert.equal(fetches.length, 0);
});

test("a repeated workspace notification preserves AssemblyAI and a switch preserves local retries", async (t) => {
  const workspace = setupDictationWorkspaceSwitch(t);
  fetchResponse = dictationResponse({ text: "same workspace text" });
  workspace.holdPolicy();
  const pending = assemblyAiSurfaces.dictation();
  workspace.switchWorkspace("original-workspace");
  workspace.releasePolicy();
  assert.equal((await pending).text, "same workspace text");

  const local = invoke({
    ...ASSEMBLYAI_DICTATION,
    useLocalWhisper: true,
    transcriptionMode: "local",
  });
  workspace.switchWorkspace("next-workspace");
  assert.equal((await local).success, true);
});

test("a workspace switch during final policy validation discards the AssemblyAI result", async (t) => {
  for (const [surface, run] of Object.entries(assemblyAiSurfaces)) {
    await t.test(surface, async (t) => {
      const workspace = setupDictationWorkspaceSwitch(t);
      textUpdates.length = 0;
      statusUpdates.length = 0;
      fetchResponse = () => ({
        ok: true,
        json: async () => {
          workspace.holdPolicy();
          setImmediate(() => {
            workspace.switchWorkspace("next-workspace");
            workspace.releasePolicy();
          });
          return { text: "previous workspace text", llm_response: "Previous rewrite." };
        },
      });
      const result = await run();
      assert.equal(result.code, "MANAGED_CONFIG_CHANGED");
      assert.equal(result.text, undefined);
      assert.equal(result.cleanedText, undefined);
      assert.deepEqual(textUpdates, []);
      assert.deepEqual(statusUpdates, []);
    });
  }
});

test("when a later AssemblyAI chunk fails, History keeps the recording and does not save a partial transcript", async (t) => {
  const previous = { fetchResponse, splitBehavior };
  const row = fakeThis.databaseManager.getTranscriptionById(7);
  const oldDuration = row.audio_duration_ms;
  t.after(() => {
    ({ fetchResponse, splitBehavior } = previous);
    row.audio_duration_ms = oldDuration;
  });
  row.audio_duration_ms = 1_201_000;
  const original = fakeThis.audioStorageManager.getAudioBuffer(7);
  splitBehavior = piecesOf(3);
  splitCalls.length = 0;
  textUpdates.length = 0;
  let requests = 0;
  fetchResponse = () =>
    ++requests === 1
      ? dictationResponse({ text: "first part" })()
      : new Response("Unavailable", { status: 503 });

  const result = await invoke(ASSEMBLYAI_DICTATION);
  assert.equal(result.success, false);
  assert.equal(result.status, 503);
  assert.equal(requests, 2);
  assert.deepEqual(textUpdates, []);
  assert.deepEqual(fakeThis.audioStorageManager.getAudioBuffer(7), original);
  assert.equal(fs.existsSync(splitCalls[0].outputDir), false);
});

test("AssemblyAI waits for a signed-in workspace to resolve and for both workspace IDs to agree", async (t) => {
  accountWorkspaces = [{ id: "new-workspace" }];
  fakeThis._enterpriseAudioScopeRevision++;
  t.after(() => {
    accountWorkspaces = [];
    fakeThis._enterpriseAudioScope = null;
    delete fakeThis.databaseManager.activeWorkspaceId;
    fakeThis._enterpriseAudioScopeRevision++;
  });
  fetches.length = 0;
  const pending = await assemblyAiSurfaces.dictation();
  assert.equal(pending.code, "AUTH_CONTEXT_CHANGED");
  fakeThis.databaseManager.activeWorkspaceId = "old-workspace";
  fakeThis._enterpriseAudioScope = { workspaceId: "new-workspace" };
  const switched = await assemblyAiSurfaces.dictation();
  assert.equal(switched.code, "MANAGED_CONFIG_CHANGED");
  assert.equal(fetches.length, 0);
});

test("a workspace switch during the AssemblyAI cleanup lookup prevents upload", async (t) => {
  fakeThis.databaseManager.activeWorkspaceId = "first-workspace";
  t.after(() => {
    delete fakeThis.databaseManager.activeWorkspaceId;
  });
  t.mock.method(fakeThis.enterpriseIdentityManager, "resolveProvider", async () => {
    fakeThis.databaseManager.activeWorkspaceId = "next-workspace";
    return { managed: false };
  });
  fetches.length = 0;
  const result = await assemblyAiSurfaces.retry();
  assert.equal(result.code, "MANAGED_CONFIG_CHANGED");
  assert.equal(fetches.length, 0);
});

// Only an upload reads them, so neither is forwarded, even from a request that names them.
test("ElevenLabs dictation and Retry never ask for speaker labels or word times", async () => {
  const asked = { diarize: true, timestamps: true };
  fetches.length = 0;
  const dictation = await handlers.get("proxy-elevenlabs-transcription")(
    { sender: {} },
    { audioBuffer: new ArrayBuffer(4), ...asked }
  );
  const retry = await invoke({ ...ELEVENLABS_SETTINGS, ...asked });

  assert.equal(dictation.text, "transcribed");
  assert.equal(retry.success, true);
  assert.equal(fetches.length, 2);
  for (const { init } of fetches) {
    assert.equal(init.body.get("timestamps_granularity"), "none");
    assert.equal(init.body.has("diarize"), false);
  }
});

test("ElevenLabs dictation and Retry distinguish silence from an invalid provider response", async (t) => {
  const previous = fetchResponse;
  t.after(() => {
    fetchResponse = previous;
  });
  for (const [response, expectedCode] of [
    [() => Response.json({ text: "[pause]" }), "NO_SPEECH_DETECTED"],
    [() => Response.json(ELEVENLABS_AUDIO_TOO_SHORT, { status: 400 }), "NO_SPEECH_DETECTED"],
    [() => new Response("<html>"), "PROVIDER_ERROR"],
  ]) {
    fetchResponse = response;
    textUpdates.length = 0;
    const dictation = await handlers.get("proxy-elevenlabs-transcription")(
      { sender: {} },
      { audioBuffer: new ArrayBuffer(4) }
    );
    assert.equal(dictation.code, expectedCode);
    const retry = await invoke(ELEVENLABS_SETTINGS);
    assert.equal(retry.success, false);
    assert.equal(retry.code, expectedCode);
    assert.equal(textUpdates.length, 0, "a failed Retry must preserve the original text");
  }
});

// OpenRouter's documented reply when an account's prepaid credit is spent. Retry
// showed it as raw JSON in its toast; both paths must hand back the translated
// out-of-credits message instead.
const outOfCreditsResponse = () => {
  const body = {
    error: {
      code: 402,
      message: "Insufficient credits. Add more using https://openrouter.ai/credits",
    },
  };
  return {
    ok: false,
    status: 402,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
};

const OUT_OF_CREDITS = {
  code: "OPENROUTER_OUT_OF_CREDITS",
  messageKey: "hooks.audioRecording.errorDescriptions.openRouterOutOfCredits",
};

test("retry reads an OpenRouter 402 as out of credits", async () => {
  const previousResponse = fetchResponse;
  fetchResponse = outOfCreditsResponse;
  try {
    const retried = await invoke({
      cloudTranscriptionProvider: "openrouter",
      cloudTranscriptionModel: "openai/gpt-transcribe",
      cloudTranscriptionMode: "byok",
      transcriptionMode: "providers",
    });
    assert.equal(retried.success, false);
    assert.equal(retried.code, OUT_OF_CREDITS.code);
    assert.equal(retried.messageKey, OUT_OF_CREDITS.messageKey);
  } finally {
    fetchResponse = previousResponse;
  }
});

async function until(predicate) {
  for (let i = 0; i < 200 && !predicate(); i++) await new Promise((r) => setImmediate(r));
  assert.ok(predicate(), "condition never became true");
}

// Electron's net.fetch rejects with a plain Error whose message is the Chromium
// net error and no code; both BYOK handlers must classify it before replying.
async function withFetchRejecting(message, run) {
  const originalFetchResponse = fetchResponse;
  fetchResponse = () => {
    throw new Error(message);
  };
  try {
    return await run();
  } finally {
    fetchResponse = originalFetchResponse;
  }
}

test("retry: a net::ERR_* failure from a BYOK provider is classified as unreachable", async () => {
  const result = await withFetchRejecting("net::ERR_INTERNET_DISCONNECTED", () =>
    invoke({
      cloudTranscriptionProvider: "mistral",
      cloudTranscriptionMode: "byok",
      transcriptionMode: "providers",
    })
  );
  assert.equal(result.success, false);
  assert.equal(result.code, "PROVIDER_UNREACHABLE");
  assert.equal(result.messageKey, "providerErrors.unreachable");
  assert.equal(result.messageParams.provider, "Mistral");
  assert.equal(result.surface, "transcription");
});

test("retry: a self-hosted timeout names the user's server", async () => {
  const result = await withFetchRejecting("net::ERR_CONNECTION_TIMED_OUT", () =>
    invoke({
      transcriptionMode: "self-hosted",
      remoteTranscriptionUrl: "https://stt.example.com/v1",
      cloudTranscriptionProvider: "openai",
      cloudTranscriptionMode: "byok",
    })
  );
  assert.equal(result.code, "PROVIDER_TIMEOUT");
  assert.equal(result.messageKey, "providerErrors.selfHosted.timeout");
});

test("retry: a cancelled request (net::ERR_ABORTED) is not classified", async () => {
  const result = await withFetchRejecting("net::ERR_ABORTED", () =>
    invoke({
      cloudTranscriptionProvider: "mistral",
      cloudTranscriptionMode: "byok",
      transcriptionMode: "providers",
    })
  );
  assert.equal(result.success, false);
  assert.equal(result.messageKey, undefined);
  assert.equal(result.error, "net::ERR_ABORTED");
});

test("a failed draft write closes and removes the partial recording", async (t) => {
  const open = fs.openSync;
  const write = fs.writeSync;
  let draft;
  let draftFd;
  t.mock.method(fs, "openSync", (file, ...args) => {
    const fd = open(file, ...args);
    if (path.basename(file).startsWith("ow-voice-draft-")) {
      draft = file;
      draftFd = fd;
    }
    return fd;
  });
  t.mock.method(fs, "writeSync", (fd, audio, ...args) => {
    if (fd !== draftFd) return write(fd, audio, ...args);
    write(fd, audio.subarray(0, 4));
    throw Object.assign(new Error("Disk full"), { code: "ENOSPC" });
  });
  await assert.rejects(handlers.get("save-temp-audio")({}, WAV_BUFFER), { code: "ENOSPC" });
  assert.ok(draft);
  assert.throws(() => fs.fstatSync(draftFd), { code: "EBADF" });
  assert.equal(fs.existsSync(draft), false);
  assert.equal((await handlers.get("delete-temp-audio")({}, draft)).success, false);
});

test("a missing voice draft counts as removed", async () => {
  const { path: draft } = await handlers.get("save-temp-audio")({}, WAV_BUFFER);
  fs.unlinkSync(draft);
  assert.deepEqual(await handlers.get("delete-temp-audio")({}, draft), { success: true });
});

test("enterprise credential retirement preserves an actionable string code through IPC serialization", async (t) => {
  const { deferred } = require("./harness/deferred");
  const { ipcErrorFields } = require("../../src/helpers/ipcErrorFields");
  const credential = deferred();
  const activeMeeting = fakeThis._activeEnterpriseAudioMeeting;
  fakeThis._activeEnterpriseAudioMeeting = false;
  t.after(() => {
    fakeThis._activeEnterpriseAudioMeeting = activeMeeting;
    credential.resolve("rotated-key");
  });
  t.mock.method(fakeThis.enterpriseIdentityManager, "resolveProvider", async () => ({
    managed: true,
    provider: "openai-compatible",
    generation: 1,
    version: 1,
    identity: { accountId: "account-a", workspaceId: "workspace-a" },
    config: {
      batch: {
        endpoint: "https://gateway.test/transcribe",
        defaultDeployment: "speech",
        authentication: { type: "bearer", credentialSlot: "http" },
      },
    },
  }));
  const read = t.mock.method(fakeThis.enterpriseAudioCredentials, "read", () => credential.promise);
  const request = t.mock.method(fakeThis.enterpriseAudioTransport, "request", async () => {
    throw new Error("Retired audio must not be sent");
  });
  const profile = await fakeThis.enterpriseAudioRuntime.resolve({});
  const pending = profile.request({});
  await new Promise(setImmediate);
  assert.equal(read.mock.callCount(), 1);
  fakeThis._retireEnterpriseAudio();
  await assert.rejects(pending, (error) => {
    const result = ipcErrorFields(error);
    assert.equal(result.code, "MANAGED_CONFIG_CHANGED");
    assert.equal(result.messageKey, "common.managedConfigUnavailable");
    assert.equal(result.error, "Enterprise audio configuration changed");
    return true;
  });
  assert.equal(request.mock.callCount(), 0);
});

test("main enterprise audio resolution honors provider and mode policy before HTTP or socket creation", async (t) => {
  t.after(() => {
    policySnapshot = { success: true, managed: false };
  });
  const resolved = {
    managed: true,
    provider: "openai-compatible",
    mode: "managed_default",
    allowManualSetup: true,
    generation: 1,
    version: 1,
    identity: { accountId: "account-a", workspaceId: "workspace-a" },
    config: {
      batch: {
        endpoint: "https://gateway.test/transcribe",
        defaultDeployment: "speech",
        authentication: { type: "bearer", credentialSlot: "http" },
      },
      realtime: {
        endpoint: "wss://gateway.test/realtime",
        defaultDeployment: "speech",
        protocol: "openai-transcription-ga",
        authentication: { type: "bearer", credentialSlot: "socket" },
      },
    },
  };
  t.mock.method(fakeThis.enterpriseIdentityManager, "resolveProvider", async () => resolved);
  t.mock.method(fakeThis.enterpriseAudioCredentials, "read", async () => "device-key");
  const request = t.mock.method(
    fakeThis.enterpriseAudioTransport,
    "request",
    async () => new Response('{"text":"allowed"}')
  );
  const socket = t.mock.method(fakeThis.enterpriseAudioTransport, "createSocket", async () => ({}));
  for (const transcription of [
    { allowedModes: ["local"], allowedEnterpriseProviders: [] },
    { allowedModes: ["local", "enterprise"], allowedEnterpriseProviders: ["azure"] },
  ]) {
    policySnapshot = {
      success: true,
      managed: true,
      policy: {
        ...require("../../src/helpers/managedDevicePolicy").defaultDevicePolicy(),
        transcription: {
          ...require("../../src/helpers/managedDevicePolicy").defaultDevicePolicy().transcription,
          ...transcription,
        },
      },
    };
    for (const operation of ["batch", "realtime"]) {
      resolved.mode = "managed_default";
      resolved.allowManualSetup = true;
      assert.equal(await fakeThis.enterpriseAudioRuntime.resolve({}, operation), null);
      for (const [mode, allowManualSetup] of [
        ["managed_required", true],
        ["managed_default", false],
      ]) {
        Object.assign(resolved, { mode, allowManualSetup });
        await assert.rejects(fakeThis.enterpriseAudioRuntime.resolve({}, operation), {
          code: "PROVIDER_POLICY_CONFLICT",
          messageKey: "common.managedPolicyConflict",
        });
      }
    }
  }
  assert.equal(request.mock.callCount(), 0);
  assert.equal(socket.mock.callCount(), 0);

  Object.assign(resolved, { mode: "managed_default", allowManualSetup: true });
  policySnapshot = { success: true, managed: false };
  const batch = await fakeThis.enterpriseAudioRuntime.resolve({}, "batch");
  const realtime = await fakeThis.enterpriseAudioRuntime.resolve({}, "realtime");
  await batch.request({});
  await realtime.createSocket();
  assert.equal(request.mock.callCount(), 1);
  assert.equal(socket.mock.callCount(), 1);
  policySnapshot = {
    success: true,
    managed: true,
    policy: {
      ...require("../../src/helpers/managedDevicePolicy").defaultDevicePolicy(),
      transcription: {
        ...require("../../src/helpers/managedDevicePolicy").defaultDevicePolicy().transcription,
        allowedModes: ["local"],
        allowedEnterpriseProviders: [],
      },
    },
  };
  await assert.rejects(batch.request({}), { code: "MANAGED_CONFIG_CHANGED" });
  await assert.rejects(realtime.createSocket(), { code: "MANAGED_CONFIG_CHANGED" });
  assert.equal(request.mock.callCount(), 1);
  assert.equal(socket.mock.callCount(), 1);
  policySnapshot = { success: false, code: "POLICY_UNRESOLVABLE" };
  await assert.rejects(fakeThis.enterpriseAudioRuntime.resolve({}, "realtime"), {
    code: "POLICY_UNRESOLVABLE",
  });
});

test("a valid provider restriction aborts an attested batch request and discards its late result", async (t) => {
  const { deferred } = require("./harness/deferred");
  const started = deferred();
  const finish = deferred();
  const previous = tinfoilBehavior;
  let signal;
  t.after(() => {
    tinfoilBehavior = previous;
    policySnapshot = { success: true, managed: false };
    finish.resolve();
  });
  policySnapshot = { success: true, managed: false };
  await fakeThis.refreshEffectivePolicy();
  tinfoilBehavior = async (options) => {
    signal = options.signal;
    started.resolve();
    await finish.promise;
    return { text: "late" };
  };
  const pending = handlers.get("proxy-tinfoil-transcription")(
    { sender: {} },
    { audioBuffer: new Uint8Array([1]) }
  );
  await started.promise;
  const policy = require("../../src/helpers/managedDevicePolicy").defaultDevicePolicy();
  policy.transcription.allowedByokProviders = ["openai"];
  policySnapshot = { success: true, managed: true, policy };
  await fakeThis.refreshEffectivePolicy();
  assert.equal(signal.aborted, true);
  finish.resolve();
  assert.equal((await pending).code, "DEVICE_POLICY_BLOCKED");
});

test("policy revocation during retry conversion prevents transmission", async (t) => {
  const previousConvert = convertBehavior;
  t.after(async () => {
    convertBehavior = previousConvert;
    prepareUploadBehavior = undefined;
    policySnapshot = { success: true, managed: false };
    await fakeThis.refreshEffectivePolicy();
  });
  for (const surface of ["retry"]) {
    for (const restriction of ["mode", "provider"]) {
      await t.test(`${surface}: ${restriction}`, async () => {
        policySnapshot = { success: true, managed: false };
        await fakeThis.refreshEffectivePolicy();
        fetches.length = 0;
        textUpdates.length = 0;
        const revoke = async () => {
          const policy = require("../../src/helpers/managedDevicePolicy").defaultDevicePolicy();
          if (restriction === "mode") policy.transcription.allowedModes = ["local"];
          else policy.transcription.allowedByokProviders = ["openai"];
          policySnapshot = { success: true, managed: true, policy };
          await fakeThis.refreshEffectivePolicy();
        };
        convertBehavior = async () => {
          await revoke();
          return CONVERTED_WAV;
        };
        prepareUploadBehavior = async (sourcePath) => {
          await revoke();
          return { path: sourcePath, cleanup() {} };
        };
        const result = await invoke({
          transcriptionMode: "providers",
          cloudTranscriptionMode: "byok",
          cloudTranscriptionProvider: "custom",
          cloudTranscriptionBaseUrl: "https://speech.example.test/v1",
          cloudTranscriptionModel: "speech",
        });
        assert.equal(result.code, "DEVICE_POLICY_BLOCKED");
        assert.equal(fetches.length, 0);
        assert.equal(textUpdates.length, 0);
      });
    }
  }
});

test("a revoked retry aborts the provider and cannot save an ignored late result", async (t) => {
  const previous = tinfoilBehavior;
  t.after(async () => {
    tinfoilBehavior = previous;
    policySnapshot = { success: true, managed: false };
    await fakeThis.refreshEffectivePolicy();
  });
  policySnapshot = { success: true, managed: false };
  await fakeThis.refreshEffectivePolicy();
  textUpdates.length = 0;
  let signal;
  tinfoilBehavior = async (options) => {
    signal = options.signal;
    const policy = require("../../src/helpers/managedDevicePolicy").defaultDevicePolicy();
    policy.transcription.allowedByokProviders = ["openai"];
    policySnapshot = { success: true, managed: true, policy };
    await fakeThis.refreshEffectivePolicy();
    return { text: "revoked output" };
  };
  const result = await invoke({
    transcriptionMode: "providers",
    cloudTranscriptionMode: "byok",
    cloudTranscriptionProvider: "tinfoil",
  });
  assert.equal(signal.aborted, true);
  assert.equal(result.code, "DEVICE_POLICY_BLOCKED");
  assert.equal(textUpdates.length, 0);
});

test("a retry that turns remote doesn't upload on a verdict still on its way", async (t) => {
  const { POLICY_TIMEOUT_MS } = require("../../src/helpers/policyTimeout");
  const { deferred } = require("./harness/deferred");
  const lookup = deferred();
  const previousTokenState = tokenState;
  t.after(async () => {
    policyLookupGate = null;
    lookup.resolve();
    tokenState = previousTokenState;
    await fakeThis.refreshEffectivePolicy();
  });
  // A rotated token whose lookup hasn't answered, with nothing held.
  policyLookupGate = lookup.promise;
  tokenState = { ...tokenState, generation: tokenState.generation + 1 };
  fetches.length = 0;
  t.mock.timers.enable({ apis: ["setTimeout"] });

  let result;
  const retry = invoke({
    transcriptionMode: "providers",
    cloudTranscriptionMode: "byok",
    cloudTranscriptionProvider: "mistral",
  }).then((value) => {
    result = value;
  });
  for (let turn = 0; turn < 20 && !result; turn++) {
    await new Promise(setImmediate);
    t.mock.timers.tick(POLICY_TIMEOUT_MS);
  }
  assert.equal(fetches.length, 0);
  await retry;
  assert.equal(result.code, "DEVICE_POLICY_BLOCKED");
});

test("a local retry ignores a retained cloud preference when cloud inference is forbidden", async (t) => {
  t.after(async () => {
    policySnapshot = { success: true, managed: false };
    await fakeThis.refreshEffectivePolicy();
  });
  const policy = require("../../src/helpers/managedDevicePolicy").defaultDevicePolicy();
  policy.transcription.allowedModes = ["local"];
  policySnapshot = { success: true, managed: true, policy };
  await fakeThis.refreshEffectivePolicy();
  fetches.length = 0;
  const result = await invoke({
    transcriptionMode: "local",
    useLocalWhisper: true,
    cloudTranscriptionMode: "openwhispr",
    localTranscriptionProvider: "whisper",
  });
  assert.equal(result.success, true);
  assert.equal(fetches.length, 0);
});

test("agent-only revocation retires IPC requests and enterprise chat while retaining cleanup", () => {
  const policy = require("../../src/helpers/managedDevicePolicy").defaultDevicePolicy();
  policy.features.agentEnabled = false;
  const snapshot = { success: true, managed: true, policy };
  const agentRequests = [
    { channel: "cloud-reason", args: ["private", { requestPurpose: "agent" }] },
    {
      channel: "process-anthropic-reasoning",
      args: ["private", "model", null, { requiresAgent: true }],
    },
    {
      channel: "process-enterprise-reasoning",
      args: ["private", "model", null, { provider: "bedrock", requiresAgent: true }],
    },
  ].map((operation) => [new AbortController(), operation]);
  const cleanup = new AbortController();
  const stream = new AbortController();
  try {
    for (const [controller, operation] of agentRequests)
      fakeThis._productRequests.set(controller, operation);
    fakeThis._productRequests.set(cleanup, { channel: "cloud-reason", args: ["private", {}] });
    fakeThis._enterpriseStreamProviders.set("agent-stream", "bedrock");
    fakeThis.enterpriseStreamAborts.set("agent-stream", stream);
    fakeThis._retireDisallowedProductWork(snapshot);
    for (const [controller] of agentRequests) assert.equal(controller.signal.aborted, true);
    assert.equal(stream.signal.aborted, true);
    assert.equal(cleanup.signal.aborted, false);
  } finally {
    for (const [controller] of agentRequests) fakeThis._productRequests.delete(controller);
    fakeThis._productRequests.delete(cleanup);
    fakeThis._enterpriseStreamProviders.delete("agent-stream");
    fakeThis.enterpriseStreamAborts.delete("agent-stream");
  }
});

test("self-hosted Custom retries do not require BYOK permission", async (t) => {
  t.after(async () => {
    policySnapshot = { success: true, managed: false };
    await fakeThis.refreshEffectivePolicy();
  });
  const policy = require("../../src/helpers/managedDevicePolicy").defaultDevicePolicy();
  policy.transcription.allowedModes = ["self-hosted"];
  policy.transcription.allowedByokProviders = [];
  policySnapshot = { success: true, managed: true, policy };
  await fakeThis.refreshEffectivePolicy();
  fetches.length = 0;
  const retry = await invoke(
    {
      transcriptionMode: "self-hosted",
      cloudTranscriptionMode: "byok",
      cloudTranscriptionProvider: "custom",
      cloudTranscriptionBaseUrl: "https://speech.example.test/v1",
      cloudTranscriptionModel: "speech",
    },
    8
  );
  assert.equal(retry.success, true);
  assert.equal(fetches.length, 1);
});

test("revoked local agent inference is cancelled by id and leaves ordinary cleanup available", async (t) => {
  const { deferred } = require("./harness/deferred");
  const started = deferred(),
    finish = deferred();
  const cancelled = [];
  t.after(async () => {
    finish.resolve("late");
    localReasoningBehavior = async () => "local output";
    localReasoningCancel = () => {};
    policySnapshot = { success: true, managed: false };
    await fakeThis.refreshEffectivePolicy();
  });
  policySnapshot = { success: true, managed: false };
  await fakeThis.refreshEffectivePolicy();
  localReasoningBehavior = async (_text, _model, config) => {
    assert.equal(config.requestId, "agent-job");
    started.resolve();
    return finish.promise;
  };
  localReasoningCancel = (id) => {
    cancelled.push(id);
    finish.resolve("late agent output");
  };
  const handler = handlers.get("process-local-reasoning");
  const pending = handler({ sender: {} }, "private", "local-model", null, {
    requiresAgent: true,
    requestId: "agent-job",
  });
  await started.promise;
  const policy = require("../../src/helpers/managedDevicePolicy").defaultDevicePolicy();
  policy.features.agentEnabled = false;
  policySnapshot = { success: true, managed: true, policy };
  await fakeThis.refreshEffectivePolicy();
  assert.deepEqual(cancelled, ["agent-job"]);
  assert.equal((await pending).code, "DEVICE_POLICY_BLOCKED");
  localReasoningBehavior = async () => "permitted cleanup";
  const cleanup = await handler({ sender: {} }, "private", "local-model", null, {
    requestId: "cleanup-job",
  });
  assert.equal(cleanup.success, true);
  assert.equal(cleanup.text, "permitted cleanup");
});

test("local transcription retry propagates policy retirement to both native decoders", async (t) => {
  const previousParakeet = parakeetBehavior,
    previousWhisper = whisperBehavior;
  t.after(async () => {
    parakeetBehavior = previousParakeet;
    whisperBehavior = previousWhisper;
    policySnapshot = { success: true, managed: false };
    await fakeThis.refreshEffectivePolicy();
  });
  for (const provider of ["whisper", "parakeet"]) {
    policySnapshot = { success: true, managed: false };
    await fakeThis.refreshEffectivePolicy();
    const transcribe = async (_buffer, options) => {
      const policy = require("../../src/helpers/managedDevicePolicy").defaultDevicePolicy();
      policy.transcription.allowedModes = ["providers"];
      policySnapshot = { success: true, managed: true, policy };
      await fakeThis.refreshEffectivePolicy();
      assert.equal(options.signal.aborted, true);
      return { success: true, text: "late" };
    };
    parakeetBehavior = transcribe;
    whisperBehavior = transcribe;
    const result = await invoke({
      useLocalWhisper: true,
      transcriptionMode: "local",
      localTranscriptionProvider: provider,
    });
    assert.equal(result.code, "DEVICE_POLICY_BLOCKED");
  }
});

test("fresh local dictation forwards the trusted policy signal to both decoders", async (t) => {
  const previousWhisper = whisperBehavior,
    previousParakeet = parakeetBehavior;
  t.after(async () => {
    whisperBehavior = previousWhisper;
    parakeetBehavior = previousParakeet;
    policySnapshot = { success: true, managed: false };
    await fakeThis.refreshEffectivePolicy();
  });
  for (const provider of ["whisper", "parakeet"]) {
    policySnapshot = { success: true, managed: false };
    await fakeThis.refreshEffectivePolicy();
    let decoderSignal;
    const decode = async (_buffer, options) => {
      decoderSignal = options.signal;
      const policy = require("../../src/helpers/managedDevicePolicy").defaultDevicePolicy();
      policy.transcription.allowedModes = ["providers"];
      policySnapshot = { success: true, managed: true, policy };
      await fakeThis.refreshEffectivePolicy();
      return { success: true, text: "late output" };
    };
    whisperBehavior = decode;
    parakeetBehavior = decode;
    const result = await handlers.get(`transcribe-local-${provider}`)({ sender: {} }, WAV_BUFFER, {
      model: "tiny",
      signal: "untrusted",
    });
    assert.ok(decoderSignal instanceof AbortSignal);
    assert.equal(decoderSignal.aborted, true);
    assert.equal(result.code, "DEVICE_POLICY_BLOCKED");
  }
});

test("shared local file decoding refuses forbidden inference modes and minimum versions", async (t) => {
  const previousWhisper = whisperBehavior;
  let decoded = false;
  whisperBehavior = async () => {
    decoded = true;
    return { success: true, text: "forbidden" };
  };
  t.after(async () => {
    whisperBehavior = previousWhisper;
    policySnapshot = { success: true, managed: false };
    await fakeThis.refreshEffectivePolicy();
  });
  for (const restriction of ["mode", "version"]) {
    const policy = require("../../src/helpers/managedDevicePolicy").defaultDevicePolicy();
    if (restriction === "mode") policy.transcription.allowedModes = ["openwhispr"];
    else policy.minAppVersion = "99.0.0";
    policySnapshot = { success: true, managed: true, policy };
    await fakeThis.refreshEffectivePolicy();
    const result = await fakeThis.transcribeLocalFile(__filename, { provider: "whisper" });
    assert.equal(result.code, "DEVICE_POLICY_BLOCKED", restriction);
  }
  assert.equal(decoded, false);
});

test("shared local file decoding aborts both native decoders when local inference is revoked", async (t) => {
  const previousWhisper = whisperBehavior;
  const previousParakeet = parakeetBehavior;
  t.after(async () => {
    whisperBehavior = previousWhisper;
    parakeetBehavior = previousParakeet;
    policySnapshot = { success: true, managed: false };
    await fakeThis.refreshEffectivePolicy();
  });
  for (const provider of ["whisper", "nvidia"]) {
    policySnapshot = { success: true, managed: false };
    await fakeThis.refreshEffectivePolicy();
    const decode = async (_buffer, { signal }) => {
      const policy = require("../../src/helpers/managedDevicePolicy").defaultDevicePolicy();
      policy.transcription.allowedModes = ["openwhispr"];
      policySnapshot = { success: true, managed: true, policy };
      await fakeThis.refreshEffectivePolicy();
      assert.equal(signal.aborted, true, provider);
      return { success: true, text: "late transcript" };
    };
    whisperBehavior = decode;
    parakeetBehavior = decode;
    const result = await fakeThis.transcribeLocalFile(__filename, { provider });
    assert.equal(result.code, "DEVICE_POLICY_BLOCKED", provider);
    assert.equal(fakeThis._productRequests.size, 0);
  }
});

const selfHostedRetry = {
  transcriptionMode: "self-hosted",
  remoteTranscriptionUrl: "http://127.0.0.1:8178/v1",
  remoteTranscriptionModel: "orukeet-v0.1.0",
  cloudTranscriptionProvider: "custom",
};

async function withSelfHostedHeaders(value, run) {
  const previous = selfHostedHeaders;
  selfHostedHeaders = value;
  try {
    await run();
  } finally {
    selfHostedHeaders = previous;
  }
}

test("self-hosted retry sends dictation's headers and keeps Orukeet authentication", async () => {
  fetches.length = 0;
  assert.equal((await invoke(selfHostedRetry)).success, true);
  assert.equal(fetches[0].init.redirect, "error");
  assert.equal(fetches[0].init.headers["x-api-key"], "dictation-key");
  assert.equal(fetches[0].init.headers.authorization, "Bearer ck-custom");
  fetches.length = 0;
  assert.equal(
    (await invoke({ cloudTranscriptionMode: "byok", cloudTranscriptionProvider: "openai" }))
      .success,
    true
  );
  assert.equal(new Headers(fetches[0].init.headers).get("x-api-key"), null);
});

test("self-hosted retry without effective custom headers keeps redirect follow", async () => {
  await withSelfHostedHeaders(
    JSON.stringify({ dictation: [{ name: "", value: "" }], upload: [{ name: " ", value: "" }] }),
    async () => {
      const settings = { ...selfHostedRetry, remoteTranscriptionModel: "whisper-1" };
      fetches.length = 0;
      assert.equal((await invoke(settings)).success, true);
      assert.equal(fetches[0].init.redirect, "follow");
      assert.equal(new Headers(fetches[0].init.headers).has("authorization"), false);
    }
  );
});

test("an invalid stored header fails retry with a Settings link and sends nothing", async () => {
  await withSelfHostedHeaders(
    JSON.stringify({
      dictation: [{ name: "Content-Type", value: "text/plain" }],
      upload: [{ name: "X-Key", value: "“curly”" }],
    }),
    async () => {
      fetches.length = 0;
      for (const result of [await invoke(selfHostedRetry)]) {
        assert.equal(result.success, false);
        assert.equal(result.code, "PROVIDER_INVALID_HEADERS");
        assert.equal(result.messageKey, "providerErrors.selfHosted.invalidHeaders");
        assert.equal(result.settingsTarget, "speechToText");
      }
      assert.equal(fetches.length, 0);
    }
  );
});

test("a redirect refused for custom headers is named on retry", async () => {
  const originalFetchResponse = fetchResponse;
  fetchResponse = () => {
    // Electron's net.fetch under redirect: "error".
    throw new Error("Attempted to redirect, but redirect policy was 'error'");
  };
  try {
    for (const result of [await invoke(selfHostedRetry)]) {
      assert.equal(result.success, false);
      assert.equal(result.code, "PROVIDER_REDIRECTED");
      assert.equal(result.messageKey, "providerErrors.selfHosted.redirected");
      assert.equal(result.settingsTarget, "speechToText");
    }
  } finally {
    fetchResponse = originalFetchResponse;
  }
});

test("local Whisper file upload and history retry use account-scoped tiered dictionary and VAD-free echo recovery", async (t) => {
  const IPCHandlers = require(handlersModulePath);
  const previousWhisper = whisperBehavior;
  const previousVad = fakeThis._resolveWhisperVadOptions;
  const previousAccountId = fakeThis.databaseManager.activeAccountId;
  const previousGetDictionary = fakeThis.databaseManager.getDictionary;
  const previousPersonalSafe = fakeThis._getPersonalDictionarySafe;
  const previousTiers = fakeThis._getDictionaryTiers;
  const previousHotwordHints = fakeThis._dictionaryHotwordHints;
  const { dictionaryWordKey } = require("../../src/utils/dictionaryWordKey");

  fakeThis._getPersonalDictionarySafe =
    IPCHandlers.prototype._getPersonalDictionarySafe.bind(fakeThis);
  fakeThis._getDictionaryTiers = IPCHandlers.prototype._getDictionaryTiers.bind(fakeThis);
  fakeThis._resolveWhisperVadOptions = () => ({ vadEnabled: true });

  t.after(() => {
    whisperBehavior = previousWhisper;
    fakeThis._resolveWhisperVadOptions = previousVad;
    fakeThis.databaseManager.activeAccountId = previousAccountId;
    fakeThis.databaseManager.getDictionary = previousGetDictionary;
    fakeThis._getPersonalDictionarySafe = previousPersonalSafe;
    fakeThis._getDictionaryTiers = previousTiers;
    fakeThis._dictionaryHotwordHints = previousHotwordHints;
  });

  // Bound account: personal sits at the tail, suppressedPersonal is stripped,
  // and trailing prompt echo is trimmed.
  fakeThis.databaseManager.activeAccountId = "acct-a";
  fakeThis.databaseManager.getDictionary = () => ["HiddenMoved", "Schellhas", "Kisfeld"];
  fakeThis._dictionaryHotwordHints = {
    accountId: "acct-a",
    space: ["SpaceTerm"],
    workspace: ["WorkspaceTerm"],
    suppressedPersonal: new Set([dictionaryWordKey("HiddenMoved")]),
  };

  const uploadCalls = [];
  whisperBehavior = async (_buffer, options) => {
    uploadCalls.push(options);
    return {
      success: true,
      text: "Hello from Schellhas. WorkspaceTerm, SpaceTerm.",
    };
  };
  const uploadResult = await fakeThis.transcribeLocalFile(__filename, {
    provider: "whisper",
    model: "turbo",
  });
  assert.equal(uploadResult.success, true);
  assert.equal(uploadResult.text, "Hello from Schellhas.");
  assert.equal(uploadCalls.length, 1);
  assert.equal(uploadCalls[0].initialPrompt, "WorkspaceTerm, SpaceTerm, Schellhas, Kisfeld");
  assert.equal(uploadCalls[0].vadEnabled, true);

  // Account switch without fresh hints: old account's shared hints must NOT leak.
  fakeThis.databaseManager.activeAccountId = "acct-b";
  fakeThis.databaseManager.getDictionary = () => ["AccountBWord", "SecondWord"];
  const retryCalls = [];
  whisperBehavior = async (_buffer, options) => {
    retryCalls.push(options);
    if (retryCalls.length === 1) {
      return { success: true, text: "AccountBWord, SecondWord" };
    }
    return { success: true, text: "Recovered quiet dictation" };
  };
  const retryResult = await invoke({
    useLocalWhisper: true,
    transcriptionMode: "local",
    localTranscriptionProvider: "whisper",
    whisperModel: "turbo",
  });
  assert.equal(retryResult.success, true);
  assert.equal(retryCalls.length, 2);
  assert.equal(retryCalls[0].initialPrompt, "AccountBWord, SecondWord");
  assert.equal("initialPrompt" in retryCalls[1], false);
  assert.equal(retryCalls[1].vadEnabled, false);
  assert.equal(textUpdates.at(-1)?.text, "Recovered quiet dictation");
});
