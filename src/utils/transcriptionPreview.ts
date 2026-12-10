import type { InferenceMode } from "../types/electron";

export function supportsLiveTranscriptionPreview(
  mode: InferenceMode,
  selectedCloudModelStreams = false
): boolean {
  return mode === "local" || (mode === "providers" && selectedCloudModelStreams);
}

export function buildLiveTranscriptionPreview(committedText = "", partialText = ""): string {
  return [committedText.trim(), partialText.trim()].filter(Boolean).join(" ");
}

/**
 * Single owner of whether the floating dictation preview shows, for both the
 * local preview window (AudioManager's `display` flag) and the BYOK streaming
 * preview below.
 */
export function shouldDisplayDictationPreview(enabled: boolean): boolean {
  return !!enabled;
}

export function shouldShowByokStreamingPreview(
  enabled: boolean,
  cloudTranscriptionMode: string
): boolean {
  return shouldDisplayDictationPreview(enabled) && cloudTranscriptionMode === "byok";
}
