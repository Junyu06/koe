import {
  isAssemblyAiRewriteAllowedByPolicy,
  isByokTranscriptionAllowed,
} from "../stores/policyRules";
import { usePolicyStore } from "../stores/policyStore";
import type { ManagedTranscriptionResolution } from "../helpers/transcriptionRoute";

// This build has no Enterprise workspace, so no managed transcription or
// managed cleanup ever applies: the user's own setup always routes.

export function canUseAssemblyAiRewrite(): boolean {
  return isAssemblyAiRewriteAllowedByPolicy(usePolicyStore.getState());
}

export function allowsPersonalDictationCleanup(): boolean {
  return true;
}

export function isByokTranscriptionModelAllowed(provider: string, model?: string): boolean {
  return isByokTranscriptionAllowed(
    usePolicyStore.getState(),
    provider,
    model,
    allowsPersonalDictationCleanup
  );
}

export function isManagedTranscriptionActive(): boolean {
  return false;
}

export function getManagedTranscriptionResolution(
  _operation: "batch" | "realtime" = "batch"
): ManagedTranscriptionResolution | undefined {
  return undefined;
}
