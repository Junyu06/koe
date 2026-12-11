import type { InferenceScope } from "../config/inferenceScopes";
import { create } from "zustand";
import type {
  EnterpriseSetupMode,
  ManagedEnterpriseConfig,
  ManagedEnterpriseScope,
  ManagedEnterpriseScopeResolution,
} from "../types/enterpriseIdentity";

// This build has no OpenWhispr account or Enterprise workspace, so there is
// never a managed provider: every scope resolves to the user's own setup and
// every inference route is personal. The exports keep upstream's API so the
// dictation path's route checks need no changes.

type AudioOperation = "batch" | "realtime";
type AudioOperations = AudioOperation[] | null;

interface EnterpriseIdentityState {
  accountId: string | null;
  workspaceId: string | null;
  authGeneration: number | null;
  status: "idle" | "loading" | "ready" | "error";
  config: ManagedEnterpriseConfig | null;
  error: string | null;
  anthropicModels: Partial<Record<InferenceScope, string>>;
  managedScopes: ManagedEnterpriseScope[];
  enforcedScopes: ManagedEnterpriseScope[];
  managedAudioOperations: AudioOperations;
  enforcedAudioOperations: AudioOperations;
  refresh: (
    accountId: string,
    workspaceId: string,
    authGeneration: number,
    forceRefresh?: boolean
  ) => Promise<void>;
  clear: (options?: unknown) => void;
}

export const useEnterpriseIdentityStore = create<EnterpriseIdentityState>(() => ({
  accountId: null,
  workspaceId: null,
  authGeneration: null,
  status: "idle",
  config: null,
  error: null,
  anthropicModels: {},
  managedScopes: [],
  enforcedScopes: [],
  managedAudioOperations: null,
  enforcedAudioOperations: null,
  refresh: async () => {},
  clear: () => {},
}));

export function refreshEnterpriseIdentityForUse(): Promise<void> | undefined {
  return undefined;
}

export async function waitForPendingEnterpriseIdentity(): Promise<void> {}

export function setManagedAnthropicModel(_scope: InferenceScope, _model: string): void {
  throw new Error("Model is not allowed by workspace policy.");
}

export function effectiveSetupMode(
  setupMode: EnterpriseSetupMode,
  _scope: ManagedEnterpriseScope
): EnterpriseSetupMode {
  return setupMode;
}

type TextScopeResolution =
  | Exclude<ManagedEnterpriseScopeResolution, { kind: "managed" }>
  | (Extract<ManagedEnterpriseScopeResolution, { kind: "managed" }> & {
      provider: "bedrock" | "azure" | "anthropic";
    });

const MANUAL: { kind: "manual" } = { kind: "manual" };

export function getManagedScopeResolution(
  scope: InferenceScope,
  setupMode: EnterpriseSetupMode
): TextScopeResolution;
export function getManagedScopeResolution(
  scope: ManagedEnterpriseScope,
  setupMode: EnterpriseSetupMode,
  operation?: "batch" | "realtime"
): ManagedEnterpriseScopeResolution;
export function getManagedScopeResolution(): ManagedEnterpriseScopeResolution {
  return MANUAL;
}

export function useManagedScopeResolution(
  scope: InferenceScope,
  setupMode: EnterpriseSetupMode
): TextScopeResolution;
export function useManagedScopeResolution(
  scope: ManagedEnterpriseScope,
  setupMode: EnterpriseSetupMode,
  operation?: "batch" | "realtime"
): ManagedEnterpriseScopeResolution;
export function useManagedScopeResolution(): ManagedEnterpriseScopeResolution {
  return MANUAL;
}

export const PERSONAL_INFERENCE_ROUTE = "personal";

/** What a dictation can send for text inference: cleanup, a command or selection edit, translation. */
export const DICTATION_INFERENCE_SCOPES: readonly InferenceScope[] = [
  "dictationCleanup",
  "dictationAgent",
  "dictationTranslation",
];

export function inferenceRoutingKey(
  _scope: InferenceScope,
  _state?: unknown,
  _setupMode?: EnterpriseSetupMode
): string {
  return PERSONAL_INFERENCE_ROUTE;
}

export function bindInferenceRouteSetupMode(
  _read: () => EnterpriseSetupMode,
  _subscribe: (onChange: () => void) => unknown
): void {}

export function captureInferenceOwner(
  _scopes: InferenceScope | readonly InferenceScope[]
): () => boolean {
  return () => true;
}

export function isInferenceRouteCurrent(
  route: string,
  _scope: InferenceScope,
  _sourceWorkspaceId?: string | null
): boolean {
  return route === PERSONAL_INFERENCE_ROUTE;
}

export function subscribeInferenceRouteChange(
  _listener: () => void,
  _scopes?: InferenceScope | readonly InferenceScope[]
): () => void {
  return () => {};
}
