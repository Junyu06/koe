const test = require("node:test");
const { afterEach } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { EventEmitter } = require("node:events");
const childProcess = require("node:child_process");

const managerModulePath = require.resolve("../../src/helpers/globeKeyManager");
const originalLoad = Module._load;
const originalPlatform = process.platform;

function setPlatform(platform) {
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
}

function makeChild() {
  const child = new EventEmitter();
  child.pid = 4242;
  child.stdout = Object.assign(new EventEmitter(), { setEncoding() {} });
  child.stderr = Object.assign(new EventEmitter(), { setEncoding() {} });
  child.stdin = Object.assign(new EventEmitter(), { writable: true, write: () => true });
  child.kill = () => {};
  return child;
}

function loadManager() {
  delete require.cache[managerModulePath];
  setPlatform("darwin");

  const children = [];
  Module._load = function loadWithMocks(request, parent, isMain) {
    if (request === "./debugLogger") {
      return { info() {}, warn() {}, debug() {}, error() {} };
    }
    if (request === "child_process") {
      return {
        ...childProcess,
        spawn: () => {
          const child = makeChild();
          children.push(child);
          return child;
        },
      };
    }
    if (request === "fs") {
      return {
        constants: { X_OK: 1 },
        statSync: () => ({ isFile: () => true }),
        existsSync: () => false,
        accessSync() {},
        openSync() {
          throw new Error("unavailable in test");
        },
      };
    }
    return originalLoad(request, parent, isMain);
  };

  try {
    return { GlobeKeyManager: require(managerModulePath), children };
  } finally {
    Module._load = originalLoad;
  }
}

function startManager() {
  const { GlobeKeyManager, children } = loadManager();
  const manager = new GlobeKeyManager();
  const focusEvents = [];
  manager.on("focus-changed", (focus) => focusEvents.push(focus));
  manager.start();
  return { manager, child: children[0], focusEvents };
}

afterEach(() => {
  Module._load = originalLoad;
  setPlatform(originalPlatform);
});

const FOCUS_JSON = {
  app: "Telegram",
  bundleId: "ru.keepcoder.Telegram",
  pid: 812,
  title: "Alice",
  windowId: 4021,
};

test("parseFocusLine reads a well-formed FOCUS line", () => {
  const { GlobeKeyManager } = loadManager();
  assert.deepEqual(
    GlobeKeyManager.parseFocusLine(`FOCUS ${JSON.stringify(FOCUS_JSON)}`),
    FOCUS_JSON
  );
});

test("parseFocusLine fills defaults for missing optional fields", () => {
  const { GlobeKeyManager } = loadManager();
  assert.deepEqual(GlobeKeyManager.parseFocusLine('FOCUS {"pid":9,"windowId":-1,"title":5}'), {
    app: "",
    bundleId: "",
    pid: 9,
    title: "",
    windowId: 0,
  });
});

test("parseFocusLine rejects malformed lines", () => {
  const { GlobeKeyManager } = loadManager();
  for (const line of [
    "FOCUS",
    "FOCUS ",
    "FOCUS {not json",
    "FOCUS null",
    "FOCUS 42",
    'FOCUS "text"',
    'FOCUS {"app":"NoPid"}',
    'FOCUS {"pid":"812"}',
    'FOCUS {"pid":0}',
    "FN_DOWN",
    undefined,
  ]) {
    assert.equal(GlobeKeyManager.parseFocusLine(line), null, `line: ${line}`);
  }
});

test("FOCUS lines become focus-changed events next to the existing key events", () => {
  const { child, focusEvents, manager } = startManager();
  const globeDowns = [];
  manager.on("globe-down", () => globeDowns.push(true));

  child.stdout.emit("data", `FN_DOWN\nFOCUS ${JSON.stringify(FOCUS_JSON)}\nFOCUS {broken\n`);

  assert.equal(globeDowns.length, 1);
  assert.deepEqual(focusEvents, [FOCUS_JSON]);
  manager.stop();
});

test("a FOCUS line split across stdout chunks is parsed once whole", () => {
  const { child, focusEvents, manager } = startManager();
  const line = `FOCUS ${JSON.stringify(FOCUS_JSON)}\n`;

  child.stdout.emit("data", line.slice(0, 20));
  assert.equal(focusEvents.length, 0);
  child.stdout.emit("data", line.slice(20));

  assert.deepEqual(focusEvents, [FOCUS_JSON]);
  manager.stop();
});
