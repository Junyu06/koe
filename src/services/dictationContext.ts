// Gathers the context one dictation brings to cleanup: a screenshot when the
// recording starts and another when it stops (the main process drops the
// second when nothing changed), the windows the user went through, and their
// last few dictations. Cleanup gets the screenshots as images beside the
// transcript, so the cleanup model itself matches what was said against what
// is on screen.

import logger from "../utils/logger";
import { providerSupportsImages } from "./ai/inferenceProviders";
import {
  getSettings,
  getEffectiveCleanupModel,
  isCloudCleanupMode,
  selectResolvedLLMConfig,
} from "../stores/settingsStore";
import type { DictationContextBlock } from "../config/prompts/dictationContext";
import type { DictationContextSnapshot, ScreenContextImage } from "../types/electron";

const RECENT_KEEP_MS = 5 * 60_000;
const RECENT_MAX = 3;
const SWITCH_MINUTES = 5;
const SWITCH_COUNT = 6;

/** What the cleanup model is told each screenshot is. */
export const SCREENSHOT_LABELS: Record<
  DictationContextSnapshot["images"][number]["label"],
  string
> = {
  start: "Screen when dictation started",
  end: "Screen when dictation ended",
  previous: "Previously focused window",
};

interface PendingContext {
  id: Promise<number | null>;
  startedAt: number;
  ended: boolean;
}

export interface ConsumedDictationContext {
  block: DictationContextBlock;
  /** Screenshots for the cleanup request, labeled, in the order to send them. */
  images: ScreenContextImage[];
}

const recentDictations: Array<{ text: string; app: string; at: number }> = [];
let pending: PendingContext | null = null;
let lastTargetApp = "";

function cleanupWillRun(): boolean {
  const s = getSettings();
  return !!s.useCleanupModel && !isCloudCleanupMode() && !!getEffectiveCleanupModel();
}

/** Provider id dictation cleanup dispatches to, for the image-support check. */
export function cleanupProviderId(state = getSettings()): string | undefined {
  const cfg = selectResolvedLLMConfig(state, "dictationCleanup");
  if (cfg.mode === "providers") return cfg.provider || undefined;
  if (cfg.mode === "self-hosted") return "lan";
  return cfg.mode === "local" ? "local" : undefined;
}

/** True when the cleanup model's route can carry screenshots. */
export function cleanupReadsImages(state = getSettings()): boolean {
  return providerSupportsImages(cleanupProviderId(state));
}

/**
 * Starts gathering context for the dictation that is starting now. Safe to
 * call on every start; does nothing when cleanup will not run.
 */
export function beginDictationContext(): void {
  const api = window.electronAPI;
  if (pending) {
    const stale = pending.id;
    void stale.then((id) => {
      if (id != null) return api?.dictationContextDiscard?.(id);
    });
  }
  pending = null;
  if (!api?.dictationContextBegin || !cleanupWillRun()) return;

  const s = getSettings();
  const wantScreen = s.dictationContextScreenEnabled && cleanupReadsImages(s);
  pending = {
    startedAt: Date.now(),
    ended: false,
    id: api
      .dictationContextBegin({
        screenshots: wantScreen
          ? {
              scope: s.dictationContextScreenScope,
              includePrevious: s.dictationContextIncludePrevious,
              maxEdge: s.dictationContextMaxEdge,
            }
          : null,
      })
      .catch((error) => {
        logger.warn("Dictation context unavailable", { error: error?.message });
        return null;
      }),
  };
}

/** The recording stopped: the main process takes the end screenshot now. */
export function endDictationContext(): void {
  const entry = pending;
  if (!entry || entry.ended) return;
  entry.ended = true;
  void entry.id.then((id) => {
    if (id != null) return window.electronAPI?.dictationContextEnd?.(id);
  });
}

async function takeSnapshot(
  id: number | null,
  waitMs: number
): Promise<DictationContextSnapshot | null> {
  const take = window.electronAPI?.dictationContextTake;
  if (id == null || !take) return null;
  try {
    return await take(id, { switchMinutes: SWITCH_MINUTES, switchCount: SWITCH_COUNT, waitMs });
  } catch (error) {
    logger.warn("Dictation context unavailable", { error: (error as Error)?.message });
    return null;
  }
}

/**
 * The context for the dictation being cleaned up, waiting for the screenshots
 * at most the configured time. Each started dictation is consumed once.
 */
export async function consumeDictationContext(): Promise<ConsumedDictationContext | null> {
  const entry = pending;
  pending = null;
  if (!entry) return null;
  const s = getSettings();
  const timeoutMs = Math.max(0, Number(s.dictationContextTimeoutMs) || 0);

  const waitStarted = Date.now();
  const snapshot = await takeSnapshot(await entry.id, timeoutMs);
  const current = snapshot?.current ?? null;
  lastTargetApp = current?.app ?? "";

  const shots = snapshot?.images ?? [];
  const images: ScreenContextImage[] = shots.map((image) => ({
    mediaType: image.mediaType,
    data: image.data,
    label: SCREENSHOT_LABELS[image.label] ?? image.label,
  }));
  logger.logReasoning("DICTATION_CONTEXT_USED", {
    waitedMs: Date.now() - waitStarted,
    timeoutMs,
    sinceStartMs: Date.now() - entry.startedAt,
    screenshots: shots.map((image) => image.label),
  });

  const now = Date.now();
  const block: DictationContextBlock = {
    target: current ? { app: current.app, title: current.title } : null,
  };
  if (images.length) {
    block.screenshots = images.map((image) => image.label || "Screenshot");
    if (shots.some((image) => image.label === "previous") && snapshot?.previous) {
      block.previousWindow = { app: snapshot.previous.app, title: snapshot.previous.title };
    }
    const end = snapshot?.end;
    if (shots.some((image) => image.label === "end") && end && current) {
      const sameWindow =
        end.windowId > 0 || current.windowId > 0
          ? end.windowId === current.windowId
          : end.pid === current.pid;
      if (!sameWindow) block.endWindow = { app: end.app, title: end.title };
    }
  }
  if (s.dictationContextRecentEnabled && snapshot?.switches?.length) {
    block.switches = snapshot.switches.map((sw) => ({
      app: sw.app,
      title: sw.title,
      agoMs: sw.agoMs,
      current: !!current && sw.windowId > 0 && sw.windowId === current.windowId,
    }));
  }
  if (s.dictationContextRecentEnabled) {
    const recent = recentDictations
      .filter((d) => entry.startedAt - d.at <= RECENT_KEEP_MS && d.at <= entry.startedAt)
      .slice(-RECENT_MAX);
    if (recent.length) {
      block.recentDictations = recent.map((d) => ({
        text: d.text,
        app: d.app,
        agoMs: Math.max(0, now - d.at),
      }));
    }
  }
  return { block, images };
}

/** Remembers a pasted dictation so the next ones can refer back to it. */
export function noteDictationOutput(text: string): void {
  const trimmed = (text || "").trim();
  if (!trimmed) return;
  const now = Date.now();
  recentDictations.push({ text: trimmed, app: lastTargetApp, at: now });
  while (
    recentDictations.length > 0 &&
    (recentDictations.length > 10 || now - recentDictations[0].at > RECENT_KEEP_MS)
  ) {
    recentDictations.shift();
  }
}
