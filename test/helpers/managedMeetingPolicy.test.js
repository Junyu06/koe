const test = require("node:test");
const assert = require("node:assert/strict");
const { createManagedMeetingPolicy } = require("../../src/helpers/managedMeetingPolicy");
const { normalizeDeviceValues } = require("../../src/helpers/managedDevicePolicy");

test("unresolved and malformed trusted policy deny capture", () => {
  for (const status of ["loading", "invalid"]) {
    const policy = createManagedMeetingPolicy({ getSnapshot: () => ({ status }) });
    assert.equal(policy.isMeetingRecordingDisabled(), true);
  }
});

test("unforced personal defaults cannot activate device management", () => {
  const policy = createManagedMeetingPolicy({
    platform: "darwin",
    getUserDefault: () => true,
    getSnapshot: () => ({ status: "absent", managed: false, policy: null }),
  });
  assert.equal(policy.isMeetingRecordingDisabled(), false);
});
