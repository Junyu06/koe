import type { InferenceMode } from "../types/electron";
import { joinTranscriptSegments } from "./transcriptJoiner.js";

export function supportsLiveTranscriptionPreview(
  mode: InferenceMode,
  selectedCloudModelStreams = false
): boolean {
  return mode === "local" || (mode === "providers" && selectedCloudModelStreams);
}

export function buildLiveTranscriptionPreview(committedText = "", partialText = ""): string {
  // The preview runs ahead of the transcript itself, so it joins the same way:
  // Chinese turns stay unspaced while Latin words keep their space (#3196).
  return joinTranscriptSegments([committedText.trim(), partialText.trim()]);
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
