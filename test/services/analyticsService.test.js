const test = require("node:test");
const assert = require("node:assert/strict");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");

const EVENT = {
  event_id: "upload-after-delete",
  occurred_at: "2026-08-30T10:00:00.000Z",
  local_date: "2026-08-30",
  word_count: 4,
  spoken_duration_ms: 2_000,
  mode: "local",
  provider: "local-whisper",
  model: "small",
  counter_version: 1,
};

const VALID_SUMMARY = {
  totalWords: 12,
  totalDictations: 2,
  totalSpokenDurationMs: 6_000,
  averageWpm: 120,
  currentStreakDays: 1,
  longestStreakDays: 2,
  wpmCoveragePercent: 100,
  daily: [
    {
      date: "2026-08-30",
      words: 12,
      dictations: 2,
      spokenDurationMs: 6_000,
    },
  ],
};

test("analytics refreshes locally on change and remotely only while cloud Insights are active", async (t) => {
  const windowListeners = new Map();
  const documentListeners = new Map();
  const intervals = new Map();
  const timeouts = new Map();
  const clearedIntervals = [];
  const clearedTimeouts = [];
  let nextIntervalId = 1;
  let nextTimeoutId = 100;
  let localChangeListener;
  let localListenerDisposed = false;
  const fakeDocument = {
    visibilityState: "visible",
    addEventListener: (name, listener) => documentListeners.set(name, listener),
    removeEventListener: (name, listener) => {
      if (documentListeners.get(name) === listener) documentListeners.delete(name);
    },
  };
  installBrowserGlobals(t, {
    window: {
      document: fakeDocument,
      addEventListener: (name, listener) => windowListeners.set(name, listener),
      removeEventListener: (name, listener) => {
        if (windowListeners.get(name) === listener) windowListeners.delete(name);
      },
      setInterval: (callback, delay) => {
        const id = nextIntervalId++;
        intervals.set(id, { callback, delay });
        return id;
      },
      clearInterval: (id) => {
        clearedIntervals.push(id);
        intervals.delete(id);
      },
      setTimeout: (callback, delay) => {
        const id = nextTimeoutId++;
        timeouts.set(id, { callback, delay });
        return id;
      },
      clearTimeout: (id) => {
        clearedTimeouts.push(id);
        timeouts.delete(id);
      },
      electronAPI: {
        onAnalyticsChanged: (listener) => {
          localChangeListener = listener;
          return () => {
            localListenerDisposed = true;
          };
        },
      },
    },
  });
  const vite = await createRendererServer(t);
  const {
    ANALYTICS_REMOTE_REFRESH_DEBOUNCE_MS,
    ANALYTICS_SUMMARY_REFRESH_INTERVAL_MS,
    subscribeToAnalyticsRefresh,
  } = await vite.ssrLoadModule("/services/AnalyticsService.ts");
  let refreshes = 0;
  const dispose = subscribeToAnalyticsRefresh(() => {
    refreshes += 1;
  }, true);

  assert.equal(refreshes, 1, "the mounted view loads immediately");
  await Promise.resolve();
  localChangeListener();
  assert.equal(refreshes, 2, "local database changes refresh immediately");
  await Promise.resolve();

  documentListeners.get("visibilitychange")();
  await Promise.resolve();
  windowListeners.get("focus")();
  assert.equal(refreshes, 2, "separate-task visibility and focus events are debounced");
  assert.deepEqual(clearedTimeouts, [100], "focus replaces the visibility debounce");
  const [focusTimeoutId, focusTimeout] = [...timeouts.entries()][0];
  assert.equal(focusTimeout.delay, ANALYTICS_REMOTE_REFRESH_DEBOUNCE_MS);
  timeouts.delete(focusTimeoutId);
  focusTimeout.callback();
  assert.equal(refreshes, 3);
  await Promise.resolve();

  const [{ callback: poll, delay }] = intervals.values();
  assert.equal(delay, ANALYTICS_SUMMARY_REFRESH_INTERVAL_MS);
  poll();
  const [pollTimeoutId, pollTimeout] = [...timeouts.entries()][0];
  timeouts.delete(pollTimeoutId);
  pollTimeout.callback();
  assert.equal(refreshes, 4, "a visible mounted view eventually sees remote-device changes");
  await Promise.resolve();

  windowListeners.get("focus")();
  fakeDocument.visibilityState = "hidden";
  documentListeners.get("visibilitychange")();
  assert.equal(timeouts.size, 0, "hiding cancels a focus refresh that has not started");
  poll();
  await Promise.resolve();
  assert.equal(refreshes, 4, "background polling does not issue cloud work");
  assert.equal(timeouts.size, 0);

  dispose();
  assert.equal(localListenerDisposed, true);
  assert.equal(windowListeners.size, 0);
  assert.equal(documentListeners.size, 0);
  assert.deepEqual(clearedIntervals, [1]);
});

test("analytics refresh does not install cloud triggers while account sync is inactive", async (t) => {
  const windowListeners = new Map();
  const documentListeners = new Map();
  let intervalCount = 0;
  let localChangeListener;
  installBrowserGlobals(t, {
    window: {
      document: {
        visibilityState: "visible",
        addEventListener: (name, listener) => documentListeners.set(name, listener),
        removeEventListener() {},
      },
      addEventListener: (name, listener) => windowListeners.set(name, listener),
      removeEventListener() {},
      setInterval: () => {
        intervalCount += 1;
        return 1;
      },
      electronAPI: {
        onAnalyticsChanged: (listener) => {
          localChangeListener = listener;
          return () => {};
        },
      },
    },
  });
  const vite = await createRendererServer(t);
  const { subscribeToAnalyticsRefresh } = await vite.ssrLoadModule("/services/AnalyticsService.ts");
  let refreshes = 0;
  const dispose = subscribeToAnalyticsRefresh(() => {
    refreshes += 1;
  }, false);

  assert.equal(windowListeners.size, 0);
  assert.equal(documentListeners.size, 0);
  assert.equal(intervalCount, 0);
  assert.equal(refreshes, 1, "device-local summaries load immediately");
  await Promise.resolve();
  localChangeListener();
  assert.equal(refreshes, 2, "device-local summaries remain live");
  dispose();
});

test("analytics refresh serializes triggers and runs one trailing refresh", async (t) => {
  let localChangeListener;
  let releaseFirstRefresh;
  installBrowserGlobals(t, {
    window: {
      electronAPI: {
        onAnalyticsChanged: (listener) => {
          localChangeListener = listener;
          return () => {};
        },
      },
    },
  });
  const vite = await createRendererServer(t);
  const { subscribeToAnalyticsRefresh } = await vite.ssrLoadModule("/services/AnalyticsService.ts");
  let activeRefreshes = 0;
  let refreshes = 0;
  let maximumConcurrentRefreshes = 0;
  const dispose = subscribeToAnalyticsRefresh(async () => {
    refreshes += 1;
    activeRefreshes += 1;
    maximumConcurrentRefreshes = Math.max(maximumConcurrentRefreshes, activeRefreshes);
    if (refreshes === 1) {
      await new Promise((resolve) => {
        releaseFirstRefresh = resolve;
      });
    }
    activeRefreshes -= 1;
  }, false);

  assert.equal(refreshes, 1);
  localChangeListener();
  localChangeListener();
  assert.equal(refreshes, 1, "new triggers wait for the active refresh");

  releaseFirstRefresh();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(refreshes, 2, "multiple waiting triggers collapse into one trailing refresh");
  assert.equal(maximumConcurrentRefreshes, 1);
  dispose();
});

test("analytics drops remote-only trailing work when the view becomes hidden", async (t) => {
  const windowListeners = new Map();
  const documentListeners = new Map();
  const timeouts = new Map();
  let nextTimeoutId = 1;
  let releaseInitialRefresh;
  const fakeDocument = {
    visibilityState: "visible",
    addEventListener: (name, listener) => documentListeners.set(name, listener),
    removeEventListener: (name, listener) => {
      if (documentListeners.get(name) === listener) documentListeners.delete(name);
    },
  };
  installBrowserGlobals(t, {
    window: {
      document: fakeDocument,
      addEventListener: (name, listener) => windowListeners.set(name, listener),
      removeEventListener: (name, listener) => {
        if (windowListeners.get(name) === listener) windowListeners.delete(name);
      },
      setInterval: () => 1,
      clearInterval: () => {},
      setTimeout: (callback) => {
        const id = nextTimeoutId++;
        timeouts.set(id, callback);
        return id;
      },
      clearTimeout: (id) => timeouts.delete(id),
      electronAPI: {
        onAnalyticsChanged: () => () => {},
      },
    },
  });
  const vite = await createRendererServer(t);
  const { subscribeToAnalyticsRefresh } = await vite.ssrLoadModule("/services/AnalyticsService.ts");
  let refreshes = 0;
  const dispose = subscribeToAnalyticsRefresh(async () => {
    refreshes += 1;
    if (refreshes === 1) {
      await new Promise((resolve) => {
        releaseInitialRefresh = resolve;
      });
    }
  }, true);

  windowListeners.get("focus")();
  const [timeoutId, remoteRefresh] = [...timeouts.entries()][0];
  timeouts.delete(timeoutId);
  remoteRefresh();
  assert.equal(refreshes, 1, "the remote refresh waits behind the initial load");

  fakeDocument.visibilityState = "hidden";
  documentListeners.get("visibilitychange")();
  releaseInitialRefresh();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(refreshes, 1, "hidden views discard queued remote-only refreshes");
  dispose();
});

// Your usage may wait out a fresh summary only on a check for other devices'
// changes, so the refresh is told which kind it is.
test("analytics refresh tells a local change apart from a check for remote changes", async (t) => {
  const documentListeners = new Map();
  const timeouts = new Map();
  let nextTimeoutId = 1;
  let localChangeListener;
  const fakeDocument = {
    visibilityState: "visible",
    addEventListener: (name, listener) => documentListeners.set(name, listener),
    removeEventListener: () => {},
  };
  installBrowserGlobals(t, {
    window: {
      document: fakeDocument,
      addEventListener: () => {},
      removeEventListener: () => {},
      setInterval: () => 1,
      clearInterval: () => {},
      setTimeout: (callback) => {
        const id = nextTimeoutId++;
        timeouts.set(id, callback);
        return id;
      },
      clearTimeout: (id) => timeouts.delete(id),
      electronAPI: {
        onAnalyticsChanged: (listener) => {
          localChangeListener = listener;
          return () => {};
        },
      },
    },
  });
  const vite = await createRendererServer(t);
  const { subscribeToAnalyticsRefresh } = await vite.ssrLoadModule("/services/AnalyticsService.ts");
  const refreshes = [];
  const dispose = subscribeToAnalyticsRefresh((dataChanged) => {
    refreshes.push(dataChanged);
  }, true);
  const runDebounced = () => {
    const [[id, callback]] = timeouts.entries();
    timeouts.delete(id);
    callback();
  };

  assert.deepEqual(refreshes, [true], "the mounted view loads everything");
  await Promise.resolve();

  localChangeListener();
  assert.deepEqual(refreshes, [true, true], "a dictation loads everything");
  await Promise.resolve();

  documentListeners.get("visibilitychange")();
  runDebounced();
  assert.deepEqual(refreshes, [true, true, false], "a plain focus only checks for remote changes");
  dispose();
});

test("a queued analytics pass resolves its upload gate only when it starts", async (t) => {
  let releaseFirstPass;
  let markFirstPassStarted;
  let clearReads = 0;
  let eventReads = 0;
  const firstPassStarted = new Promise((resolve) => {
    markFirstPassStarted = resolve;
  });
  installBrowserGlobals(t, {
    window: {
      electronAPI: {
        getPendingAnalyticsClear: async () => {
          clearReads += 1;
          if (clearReads === 1) {
            markFirstPassStarted();
            await new Promise((resolve) => {
              releaseFirstPass = resolve;
            });
          }
          return null;
        },
        getPendingAnalyticsDeletes: async () => [],
        getPendingAnalyticsEvents: async () => {
          eventReads += 1;
          return [EVENT];
        },
        cloudApiRequest: async () => {
          throw new Error("a revoked queued pass must not reach the API");
        },
      },
    },
  });
  const vite = await createRendererServer(t);
  const { syncPendingAnalytics } = await vite.ssrLoadModule("/services/AnalyticsService.ts");

  const blocking = syncPendingAnalytics({ uploadAllowed: false });
  await firstPassStarted;
  let uploadAllowed = true;
  let gateReads = 0;
  const queued = syncPendingAnalytics({
    uploadAllowed: async () => {
      gateReads += 1;
      return uploadAllowed;
    },
  });
  uploadAllowed = false;
  releaseFirstPass();

  await Promise.all([blocking, queued]);
  assert.equal(gateReads, 1);
  assert.equal(eventReads, 0, "revocation is checked before pending rows are read");
});

// getPendingAnalyticsEvents orders (counter_version = 0) ASC, occurred_at ASC,
// so live events always precede history. The early return in runAnalyticsPass
// depends on that, so the stub has to reproduce it rather than insertion order.
const inQueueOrder = (events) =>
  [...events].sort(
    (a, b) =>
      Number(a.counter_version === 0) - Number(b.counter_version === 0) ||
      a.occurred_at.localeCompare(b.occurred_at)
  );

for (const { name, clear, deletes, pending } of [
  { name: "nothing is owed", clear: null, deletes: [], pending: false },
  {
    name: "an account clear is owed",
    clear: { cleared_through: "2026-11-17T10:00:00.000Z" },
    deletes: [],
    pending: true,
  },
  {
    name: "a delete is owed",
    clear: null,
    deletes: [{ event_id: "deleted-event" }],
    pending: true,
  },
]) {
  test(`pending erasures report ${pending} when ${name}`, async (t) => {
    const calls = [];
    installBrowserGlobals(t, {
      window: {
        electronAPI: {
          getPendingAnalyticsClear: async (context) => {
            calls.push(["clear", context]);
            return clear;
          },
          getPendingAnalyticsDeletes: async (limit, context) => {
            calls.push(["deletes", limit, context]);
            return deletes;
          },
        },
      },
    });
    const vite = await createRendererServer(t);
    const { hasPendingAnalyticsErasures } = await vite.ssrLoadModule(
      "/services/AnalyticsService.ts"
    );

    const context = { accountId: "acct-1", authGeneration: 7 };
    assert.equal(await hasPendingAnalyticsErasures(context), pending);
    assert.deepEqual(
      calls,
      [
        ["clear", context],
        ["deletes", 1, context],
      ],
      "both reads are pinned to the account, and one row answers the question"
    );
  });
}
