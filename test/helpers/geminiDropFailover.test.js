const test = require("node:test");
const assert = require("node:assert/strict");
const { loadAudioManager } = require("./harness/audioManager");

function installFakeStreamingAudioGraph(window, { onFrameRef } = {}) {
  class FakeAudioContext {
    constructor() {
      this.state = "running";
      this.sampleRate = 16000;
      this.audioWorklet = {
        addModule: async () => {},
      };
    }
    createMediaStreamSource() {
      return { connect() {}, disconnect() {} };
    }
    createAnalyser() {
      return { fftSize: 2048 };
    }
    async resume() {}
    async close() {
      this.state = "closed";
    }
  }

  class FakeAudioWorkletNode {
    constructor() {
      this.port = {
        onmessage: null,
        postMessage: (msg) => {
          if (msg === "stop") this.port.onmessage?.({ data: "flushed" });
        },
      };
      if (onFrameRef) onFrameRef.current = (pcm) => this.port.onmessage?.({ data: pcm });
    }
    disconnect() {}
  }

  globalThis.AudioContext = FakeAudioContext;
  globalThis.AudioWorkletNode = FakeAudioWorkletNode;
  window.AudioContext = FakeAudioContext;
  window.AudioWorkletNode = FakeAudioWorkletNode;
}

function createFakeStream() {
  return {
    getTracks: () => [{ stop() {} }],
    getAudioTracks: () => [
      {
        label: "Test Mic",
        readyState: "live",
        muted: false,
        getSettings: () => ({ deviceId: "mic-1", sampleRate: 48000, channelCount: 1 }),
        stop() {},
      },
    ],
  };
}

function stubStreamingManager(createManager, overrides = {}) {
  const stream = createFakeStream();
  return createManager({
    sttConfig: { dictation: { mode: "streaming" }, streamingProvider: "gemini" },
    sttConfigGeneration: 0,
    isRecording: false,
    isStreaming: false,
    isProcessing: false,
    streamingStartInProgress: false,
    _streamingStartSettlementWaiters: [],
    _streamingCancellationGeneration: 0,
    _streamingSessionGeneration: 0,
    _activationCaptureGeneration: 0,
    warmupFailureStreak: 0,
    workletModuleLoaded: false,
    cachedMicDeviceId: "mic-1",
    preparedMicCapture: {
      active: false,
      take: async () => ({ stream, constraints: { audio: true }, chunks: [] }),
    },
    micRecovery: { stop() {} },
    isRecordingAllowedByPolicy: () => true,
    _beginActivationCapture: async () => true,
    _takeActivationCapture: () => null,
    _cancelActivationCapture() {},
    _startRecordingSpool: () => ({ addSegment: () => () => {}, finish() {} }),
    _takeRecordingSpool: () => null,
    startStreamingFallbackRecorder() {
      this.streamingFallbackRecorder = { state: "recording", stop() {} };
      return this.streamingFallbackRecorder;
    },
    finishStreamingFallbackSegment: async () => null,
    collectStreamingFallbackAudio: async () => null,
    beginMicRecovery: async () => {},
    getWorkletBlobUrl: () => "blob:worklet",
    cacheMicrophoneDeviceId: async () => {},
    _warmMicDriverIfCold: async () => {},
    _markCaptureStreamReleased() {},
    ...overrides,
  });
}

// A Gemini dictation with its socket and uploads under the test's control.
async function startGeminiDictation(
  t,
  {
    finalize = () => ({ success: false }),
    stopText = "",
    recording = true,
    loudness = 6000,
    upload,
  }
) {
  const frameSender = { current: null };
  const { window, createManager } = await loadAudioManager(t, {
    cachePrefix: "openwhispr-gemini-drop-",
    settingsKey: "__geminiDropSettings",
    settings: {
      useLocalWhisper: false,
      cloudTranscriptionMode: "byok",
      cloudTranscriptionProvider: "gemini",
      cloudTranscriptionModel: "gemini-3.5-transcribe-live",
      isSignedIn: false,
      preferredLanguage: "en",
      toneStyleEnabled: false,
      customPrompts: {},
    },
  });
  installFakeStreamingAudioGraph(window, { onFrameRef: frameSender });

  const emit = {};
  const listen = (name) => (callback) => {
    emit[name] = callback;
    return () => {};
  };
  const seen = { sent: 0, finalizes: 0, uploads: [], errors: [], completions: [], failed: [] };
  Object.assign(window.electronAPI, {
    geminiStreamingStart: async () => ({ success: true, usedWarmConnection: true }),
    geminiStreamingSend: () => (seen.sent += 1),
    geminiStreamingFinalize: async () => {
      seen.finalizes += 1;
      return finalize();
    },
    geminiStreamingStop: async () => ({ success: true, text: stopText }),
    onGeminiPartialTranscript: listen("partial"),
    onGeminiFinalTranscript: listen("final"),
    onGeminiError: listen("error"),
    onGeminiSessionEnd: listen("sessionEnd"),
    updateDictationPreview: async () => ({ success: true }),
    hideDictationPreview: async () => ({ success: true }),
    completeDictationPreview: async () => ({ success: true }),
    dismissDictationPreview: async () => ({ success: true }),
  });

  const manager = stubStreamingManager(createManager, {
    collectStreamingFallbackAudio: async () =>
      recording ? new Blob(["the whole recording"], { type: "audio/webm" }) : null,
    processWithOpenWhisprCloud: () => assert.fail("a personal key never uploads to Cloud"),
    processWithOpenAIAPI: async (blob) => {
      seen.uploads.push(await blob.text());
      return upload();
    },
    saveFailedTranscription: async (message, _code, _metadata, kept) => {
      seen.failed.push({ message, transcript: kept.transcript });
      return true;
    },
    onTranscriptionComplete: (result) => seen.completions.push(result.text),
    onError: (error) => seen.errors.push(error),
  });

  assert.equal(await manager.startStreamingRecording(), true);
  const speak = () => {
    const frame = new Int16Array(1600).fill(loudness).buffer;
    for (let i = 0; i < 6; i += 1) frameSender.current(frame);
  };
  const drop = (text) => {
    emit.sessionEnd({ text });
    emit.error("Connection lost (code: 1006)");
  };
  speak();
  return { manager, emit, seen, speak, drop };
}

test("byok Gemini: a drop mid-recording pastes everything that was said", async (t) => {
  const { manager, emit, seen, speak, drop } = await startGeminiDictation(t, {
    stopText: "Before the drop.",
    upload: () => ({ text: "Before the drop. And after it." }),
  });
  emit.final("Before the drop.");
  drop("Before the drop.");
  const sentBeforeDrop = seen.sent;
  assert.equal(manager.isStreaming, true, "the recording carries on");
  assert.deepEqual(seen.errors, []);
  speak();
  assert.equal(seen.sent, sentBeforeDrop);

  assert.equal(await manager.stopStreamingRecording(), true);
  assert.deepEqual(seen.uploads, ["the whole recording"]);
  assert.deepEqual(seen.completions, ["Before the drop. And after it."]);
  assert.deepEqual(seen.errors, []);
});

test("byok Gemini: a socket lost while stopping uploads the recording", async (t) => {
  const { manager, emit, seen } = await startGeminiDictation(t, {
    finalize: () => ({ success: false, error: "Connection lost" }),
    stopText: "Only the start",
    upload: () => ({ text: "Only the start, then the end." }),
  });
  emit.partial("Only the start");

  assert.equal(await manager.stopStreamingRecording(), true);
  assert.equal(seen.finalizes, 1);
  assert.equal(seen.uploads.length, 1);
  assert.deepEqual(seen.completions, ["Only the start, then the end."]);
});

test("byok Gemini: what was heard before a drop outlives a failed upload", async (t) => {
  const { manager, emit, seen, drop } = await startGeminiDictation(t, {
    stopText: "Before the drop, and a half",
    upload: () => {
      throw new Error("fetch failed");
    },
  });
  emit.partial("Before the drop, and a half");
  drop("Before the drop, and a half");

  assert.equal(await manager.stopStreamingRecording(), true);
  assert.equal(seen.uploads.length, 1);
  assert.equal(seen.errors.length, 1);
  assert.equal(seen.errors[0].transcript, "Before the drop, and a half");
  assert.deepEqual(seen.failed, [
    { message: "fetch failed", transcript: "Before the drop, and a half" },
  ]);
});

test("byok Gemini: speech too quiet for the speech gate still uploads once it was heard", async (t) => {
  for (const heard of ["Barely audible", ""]) {
    const { manager, seen, drop } = await startGeminiDictation(t, {
      stopText: heard,
      loudness: 5,
      upload: () => ({ text: "Barely audible speech." }),
    });
    drop(heard);
    assert.equal(await manager.stopStreamingRecording(), true);
    assert.equal(seen.uploads.length, heard ? 1 : 0, "only silence is skipped");
    assert.deepEqual(seen.completions, [heard ? "Barely audible speech." : ""]);
  }
});

test("byok Gemini: with no recording to upload, a dropped session pastes what it heard", async (t) => {
  const { manager, seen, drop } = await startGeminiDictation(t, {
    stopText: "Before the drop.",
    recording: false,
    upload: () => assert.fail("nothing to upload"),
  });
  drop("Before the drop.");

  assert.equal(await manager.stopStreamingRecording(), true);
  assert.deepEqual(seen.completions, ["Before the drop."]);
});
