// This build has no OpenWhispr account, workspace or device management, so
// the effective policy is pinned to "unmanaged": everything the user sets up
// locally is allowed. The same API as upstream's manager is kept so the many
// readers in the IPC handlers need no changes.

const UNMANAGED_POLICY = Object.freeze({
  success: true,
  status: "unmanaged",
  managed: false,
  workspaceManaged: false,
  workspaceRequired: false,
  deviceReady: true,
  localOnly: false,
  requireSignIn: false,
  policy: null,
  accountId: null,
  authGeneration: 0,
  revision: 1,
});

const UPDATE_POLICY = Object.freeze({
  success: true,
  status: "unmanaged",
  managed: false,
  policy: null,
  revision: 1,
});

function createEffectivePolicyManager() {
  return {
    getCurrent: () => UNMANAGED_POLICY,
    getUpdatePolicy: () => UPDATE_POLICY,
    updateWorkspace() {},
    invalidate: () => UNMANAGED_POLICY,
    getPolicy: async () => UNMANAGED_POLICY,
    peekPolicy: () => UNMANAGED_POLICY,
    stop() {},
  };
}

// Kept from the removed workspace policy manager: a managed policy could turn
// screen context off. Nothing is managed here, so this only guards a snapshot
// that says otherwise.
function isScreenContextBlocked(snapshot) {
  return (
    snapshot?.code === "POLICY_UNRESOLVABLE" ||
    Boolean(snapshot?.managed && snapshot.policy?.features?.screenContextEnabled === false)
  );
}

module.exports = { createEffectivePolicyManager, isScreenContextBlocked, UNMANAGED_POLICY };
