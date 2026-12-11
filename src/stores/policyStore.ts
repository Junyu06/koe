import { create } from "zustand";
import type { PolicyDecisionSnapshot } from "./policyRules";

export interface PolicyState extends PolicyDecisionSnapshot {
  /** Account whose policy is represented by this renderer state. */
  accountId: string | null;
  authGeneration: number | null;
  revision: number;
  /** True once the org enforces a policy on this user. */
  managed: boolean;
  deviceReady: boolean;
  deviceManaged: boolean;
  workspaceManaged?: boolean;
  workspaceRequired?: boolean;
  localOnly: boolean;
  requireSignIn: boolean;
  code?: string;
  bootstrap: () => Promise<void>;
}

// This build has no OpenWhispr account, workspace or device management, so
// the policy is always "unmanaged" and ready: nothing restricts what the user
// sets up locally. The store and its API stay so policyRules readers keep working.
export function refreshEffectivePolicy(_options: { refresh?: boolean } = {}): Promise<void> {
  return Promise.resolve();
}

export const usePolicyStore = create<PolicyState>()(() => ({
  deviceReady: true,
  deviceManaged: false,
  localOnly: false,
  requireSignIn: false,
  bootstrap: refreshEffectivePolicy,
  accountId: null,
  authGeneration: null,
  revision: 1,
  status: "unmanaged",
  managed: false,
  policy: null,
  appVersion: null,
}));
