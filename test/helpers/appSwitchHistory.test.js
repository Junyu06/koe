const test = require("node:test");
const assert = require("node:assert/strict");

const { SwitchHistory } = require("../../src/helpers/appSwitchHistory");

const w = (app, title, pid, windowId) => ({
  app,
  bundleId: `com.test.${app}`,
  title,
  pid,
  windowId,
});

test("fast title churn within one window collapses into one entry", () => {
  const history = new SwitchHistory();
  history.add(w("Terminal", "build ⠋", 1, 10), 0);
  history.add(w("Terminal", "build ⠙", 1, 10), 500);
  history.add(w("Terminal", "build ⠹", 1, 10), 900);

  assert.equal(history.all().length, 1);
  assert.equal(history.all()[0].title, "build ⠹");
  assert.equal(history.all()[0].t, 0);

  history.add(w("Terminal", "other tab", 1, 10), 5000);
  assert.equal(history.all().length, 2);
});

test("a repeated identical focus does not add an entry", () => {
  const history = new SwitchHistory();
  history.add(w("Notes", "Shopping", 2, 20), 0);
  history.add(w("Notes", "Shopping", 2, 20), 10_000);
  assert.equal(history.all().length, 1);
});

test("a fast title change in a different window is a new entry", () => {
  const history = new SwitchHistory();
  history.add(w("Safari", "A", 3, 30), 0);
  history.add(w("Safari", "B", 3, 31), 100);
  assert.equal(history.all().length, 2);
});

test("entries older than 15 minutes are dropped", () => {
  const history = new SwitchHistory();
  history.add(w("Old", "", 1, 1), 0);
  history.add(w("New", "", 2, 2), 15 * 60_000 + 1);
  assert.deepEqual(
    history.all().map((entry) => entry.app),
    ["New"]
  );
});

test("history keeps at most 200 entries", () => {
  const history = new SwitchHistory();
  for (let i = 0; i < 250; i++) {
    history.add(w(`App${i}`, "", i + 1, i + 1), i);
  }
  const entries = history.all();
  assert.equal(entries.length, 200);
  assert.equal(entries[0].app, "App50");
  assert.equal(entries.at(-1).app, "App249");
});

test("recent() limits by time window and count, newest last", () => {
  const history = new SwitchHistory();
  const now = 10 * 60_000;
  history.add(w("A", "", 1, 1), now - 9 * 60_000);
  history.add(w("B", "", 2, 2), now - 2 * 60_000);
  history.add(w("C", "", 3, 3), now - 60_000);
  history.add(w("D", "", 4, 4), now - 1000);

  assert.deepEqual(
    history.recent(now, 3, 2).map((entry) => entry.app),
    ["C", "D"]
  );
  assert.deepEqual(
    history.recent(now, 3, 10).map((entry) => entry.app),
    ["B", "C", "D"]
  );
  assert.deepEqual(history.recent(now, 3, 0), []);
});

test("returned entries are copies", () => {
  const history = new SwitchHistory();
  history.add(w("A", "one", 1, 1), 0);
  history.recent(0, 1, 1)[0].title = "changed";
  assert.equal(history.all()[0].title, "one");
});

test("previousWindow skips the current window and finds the one before", () => {
  const history = new SwitchHistory();
  history.add(w("Telegram", "Alice", 2, 20), 1000);
  history.add(w("Claude", "New chat", 3, 30), 2000);

  const previous = history.previousWindow(w("Claude", "New chat", 3, 30));
  assert.equal(previous.app, "Telegram");
  assert.equal(previous.windowId, 20);
});

test("previousWindow compares by pid when the current window has no id", () => {
  const history = new SwitchHistory();
  history.add(w("Mail", "Inbox", 5, 50), 0);
  history.add(w("Finder", "Desktop", 6, 60), 3000);

  const previous = history.previousWindow(w("Finder", "", 6, 0));
  assert.equal(previous.app, "Mail");
});

test("previousWindow ignores entries without a window id", () => {
  const history = new SwitchHistory();
  history.add(w("Mail", "Inbox", 5, 50), 0);
  history.add(w("Dock", "", 7, 0), 3000);
  history.add(w("Finder", "Desktop", 6, 60), 6000);

  assert.equal(history.previousWindow(w("Finder", "Desktop", 6, 60)).app, "Mail");
  assert.equal(history.previousWindow(null).app, "Finder");
});

test("previousWindow returns null when there is no other window", () => {
  const history = new SwitchHistory();
  assert.equal(history.previousWindow(null), null);
  history.add(w("Only", "", 1, 10), 0);
  assert.equal(history.previousWindow(w("Only", "", 1, 10)), null);
});
