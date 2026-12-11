// History of focused app windows, fed by the Globe listener's focus events.
// Pure bookkeeping with no Electron imports so it runs under plain node tests.
//
// An entry is { app, bundleId, pid, title, windowId, t } with t in ms.

const KEEP_MS = 15 * 60_000;
const MAX_ENTRIES = 200;
// Title changes within one window faster than this replace the title instead
// of adding an entry (spinners, counters, typing in a document name).
const TITLE_SETTLE_MS = 2_000;

class SwitchHistory {
  constructor() {
    this.entries = [];
  }

  add(front, t) {
    if (!front || !Number.isFinite(t)) {
      return;
    }
    const last = this.entries.at(-1);
    if (last && last.pid === front.pid && last.windowId === front.windowId) {
      if (last.title === front.title) return;
      if (t - last.t < TITLE_SETTLE_MS) {
        last.title = front.title;
        return;
      }
    }
    this.entries.push({
      app: front.app,
      bundleId: front.bundleId,
      pid: front.pid,
      title: front.title,
      windowId: front.windowId,
      t,
    });
    const cutoff = t - KEEP_MS;
    while (this.entries.length > MAX_ENTRIES || (this.entries[0] && this.entries[0].t < cutoff)) {
      this.entries.shift();
    }
  }

  // Entries from the last `windowMin` minutes, at most `count`, newest last.
  recent(now, windowMin, count) {
    const cutoff = now - windowMin * 60_000;
    const limit = Math.max(0, count);
    if (limit === 0) return [];
    return this.entries
      .filter((entry) => entry.t >= cutoff)
      .slice(-limit)
      .map((entry) => ({ ...entry }));
  }

  // Most recent window that is not `current` (compared by window id when both
  // have one, otherwise by pid) and that has a capturable window id.
  previousWindow(current) {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i];
      if (!(entry.windowId > 0)) continue;
      if (!current) return { ...entry };
      const same =
        current.windowId > 0 ? entry.windowId === current.windowId : entry.pid === current.pid;
      if (!same) return { ...entry };
    }
    return null;
  }

  all() {
    return this.entries.map((entry) => ({ ...entry }));
  }
}

module.exports = { SwitchHistory, KEEP_MS, MAX_ENTRIES, TITLE_SETTLE_MS };
