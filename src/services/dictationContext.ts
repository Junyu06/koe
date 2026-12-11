// Gathers the context one dictation brings to cleanup. Started when recording
// starts, so the screenshots and the vision model's brief run while the user
// is still speaking; cleanup then waits for the brief only a bounded time.

import ReasoningService from "./ReasoningService";
import logger from "../utils/logger";
import { providerSupportsImages } from "./ai/inferenceProviders";
import {
  getSettings,
  getEffectiveCleanupModel,
  isCloudCleanupMode,
  selectScreenBriefLLMConfig,
  type ResolvedLLMConfig,
} from "../stores/settingsStore";
import {
  SCREEN_BRIEF_SYSTEM_PROMPT,
  buildScreenBriefRequest,
  parseScreenBrief,
  type DictationContextBlock,
  type ScreenBrief,
} from "../config/prompts/dictationContext";
import type { DictationContextSnapshot } from "../types/electron";

const RECENT_KEEP_MS = 5 * 60_000;
const RECENT_MAX = 3;
const SWITCH_MINUTES = 5;
const SWITCH_COUNT = 6;

interface PendingContext {
  id: number | null;
  startedAt: number;
  snapshot: Promise<DictationContextSnapshot | null>;
  briefs: Promise<{ current: ScreenBrief | null; previous: ScreenBrief | null }>;
}

const recentDictations: Array<{ text: string; app: string; at: number }> = [];
let pending: PendingContext | null = null;
let lastTargetApp = "";

function cleanupWillRun(): boolean {
  const s = getSettings();
  return !!s.useCleanupModel && !isCloudCleanupMode() && !!getEffectiveCleanupModel();
}

/** Provider id a resolved model route dispatches to, for the image-support check. */
function routeProviderId(cfg: ResolvedLLMConfig): string | undefined {
  if (cfg.mode === "providers") return cfg.provider || undefined;
  if (cfg.mode === "self-hosted") return "lan";
  return cfg.mode === "local" ? "local" : undefined;
}

/** Provider id the screen brief will dispatch to, for the image-support check. */
export function screenBriefProviderId(state = getSettings()): string | undefined {
  return routeProviderId(selectScreenBriefLLMConfig(state));
}

async function describeImage(
  image: { mediaType: string; data: string },
  window: { app: string; title: string } | null
): Promise<ScreenBrief | null> {
  const cfg = selectScreenBriefLLMConfig(getSettings());
  const screenContext = { mediaType: image.mediaType as "image/jpeg", data: image.data };
  const request = buildScreenBriefRequest(window);
  // No vision model picked: the brief runs on cleanup's own route, as before.
  const selfHosted = cfg.mode === "self-hosted";
  const reply =
    cfg.scope === "dictationCleanupVision"
      ? await ReasoningService.processText(request, cfg.model, null, {
          systemPrompt: SCREEN_BRIEF_SYSTEM_PROMPT,
          screenContext,
          inferenceScope: "dictationCleanupVision",
          provider: selfHosted ? "lan" : cfg.provider,
          lanUrl: selfHosted ? cfg.remoteUrl : undefined,
          baseUrl: !selfHosted && cfg.provider === "custom" ? cfg.cloudBaseUrl : undefined,
          customApiKey: cfg.customApiKey,
          disableThinking: cfg.disableThinking,
          reasoningEffort: cfg.reasoningEffort,
        })
      : await ReasoningService.processText(request, getEffectiveCleanupModel(), null, {
          systemPrompt: SCREEN_BRIEF_SYSTEM_PROMPT,
          screenContext,
          disableThinking: true,
          inferenceScope: "dictationCleanup",
        });
  return parseScreenBrief(reply);
}

/**
 * Starts gathering context for the dictation that is starting now. Safe to
 * call on every start; does nothing when cleanup will not run.
 */
export function beginDictationContext(): void {
  const api = window.electronAPI;
  if (pending?.id != null) void api?.dictationContextDiscard?.(pending.id);
  pending = null;
  if (!api?.dictationContextBegin || !cleanupWillRun()) return;

  const s = getSettings();
  const wantScreen =
    s.dictationContextScreenEnabled && providerSupportsImages(screenBriefProviderId(s));
  const startedAt = Date.now();
  const entry: PendingContext = {
    id: null,
    startedAt,
    snapshot: Promise.resolve(null),
    briefs: Promise.resolve({ current: null, previous: null }),
  };
  entry.snapshot = api
    .dictationContextBegin({
      screenshots: wantScreen
        ? {
            scope: s.dictationContextScreenScope,
            includePrevious: s.dictationContextIncludePrevious,
            maxEdge: s.dictationContextMaxEdge,
          }
        : null,
    })
    .then((id) => {
      entry.id = id;
      return (
        api.dictationContextTake?.(id, {
          switchMinutes: SWITCH_MINUTES,
          switchCount: SWITCH_COUNT,
          waitMs: 8000,
        }) ?? null
      );
    })
    .catch((error) => {
      logger.warn("Dictation context unavailable", { error: error?.message });
      return null;
    });

  entry.briefs = entry.snapshot.then(async (snapshot) => {
    const images = snapshot?.images ?? [];
    if (!images.length) return { current: null, previous: null };
    const started = Date.now();
    const main = images.find((i) => i.label !== "previous");
    const prev = images.find((i) => i.label === "previous");
    const settle = (p: Promise<ScreenBrief | null>) =>
      p.catch((error) => {
        logger.warn("Screen brief failed", { error: error?.message });
        return null;
      });
    const [current, previous] = await Promise.all([
      main ? settle(describeImage(main, snapshot?.current ?? null)) : Promise.resolve(null),
      prev ? settle(describeImage(prev, snapshot?.previous ?? null)) : Promise.resolve(null),
    ]);
    // Debug-level only: what the vision model read, to check against the
    // screenshots debug logging keeps.
    logger.logReasoning("SCREEN_BRIEF", {
      images: images.length,
      route: selectScreenBriefLLMConfig(getSettings()).scope,
      current,
      previous,
      durationMs: Date.now() - started,
      sinceStartMs: Date.now() - startedAt,
    });
    return { current, previous };
  });
  pending = entry;
}

/**
 * The context for the dictation being cleaned up, waiting for the screen brief
 * at most the configured time. Each started dictation is consumed once.
 */
export async function consumeDictationContext(): Promise<DictationContextBlock | null> {
  const entry = pending;
  pending = null;
  if (!entry) return null;
  const s = getSettings();
  const timeoutMs = Math.max(0, Number(s.dictationContextTimeoutMs) || 0);
  const timeout = <T>(value: T) => new Promise<T>((r) => setTimeout(() => r(value), timeoutMs));

  const waitStarted = Date.now();
  let briefInTime = false;
  const snapshot = await Promise.race([entry.snapshot, timeout(null)]);
  const briefs = await Promise.race([
    entry.briefs.then((b) => {
      briefInTime = true;
      return b;
    }),
    timeout({ current: null, previous: null }),
  ]);
  logger.logReasoning("DICTATION_CONTEXT_USED", {
    briefInTime,
    waitedMs: Date.now() - waitStarted,
    timeoutMs,
    sinceStartMs: Date.now() - entry.startedAt,
    hasBrief: !!briefs.current,
  });
  const current = snapshot?.current ?? null;
  lastTargetApp = current?.app ?? "";

  const now = Date.now();
  const block: DictationContextBlock = {
    target: current ? { app: current.app, title: current.title } : null,
    brief: briefs.current,
    previousBrief:
      briefs.previous && snapshot?.previous
        ? { ...briefs.previous, app: snapshot.previous.app, title: snapshot.previous.title }
        : null,
  };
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
  return block;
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
