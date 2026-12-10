// This build has no device management (MDM / managed preferences): the device
// policy is always absent. The same API as upstream's reader is kept so the
// callers that read it (main.js, IPC handlers) need no changes.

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

module.exports = { createManagedDevicePolicy };
