import React, { Suspense, useEffect } from "react";
import { useTranslation } from "react-i18next";
import App from "./App.jsx";
import MeetingNotificationOverlay from "./components/MeetingNotificationOverlay.tsx";
import { PermissionGuideOverlay } from "./components/onboarding/PermissionGuideOverlay";
import BackgroundModelDownloadTray from "./components/onboarding/BackgroundModelDownloadTray.tsx";
import { SettingsHost } from "./components/SettingsHost.tsx";
import { useControlPanelWindowDrag } from "./hooks/useControlPanelWindowDrag";
import { useTheme } from "./hooks/useTheme";
import { usePolicyStore } from "./stores/policyStore";
import { useSettingsStore } from "./stores/settingsStore";
import { isAgentWindow, isControlPanelWindow } from "./utils/windowContext.ts";

// No onboarding in this build: every install counts as having finished it,
// which the dictation path reads (cleanup-failure notices, onboarding demos).
localStorage.setItem("onboardingCompleted", "true");

const ControlPanel = React.lazy(() => import("./components/ControlPanel.tsx"));
const AgentWindow = React.lazy(() => import("./components/agent/AgentWindow.tsx"));

export default function AppRouter() {
  useTheme();
  const deviceReady = usePolicyStore((state) => state.deviceReady);
  useEffect(() => {
    void usePolicyStore.getState().bootstrap();
  }, []);
  if (!deviceReady) return <LoadingFallback />;
  const params = window.location.search;

  if (params.includes("permission-guide=true")) return <PermissionGuideOverlay />;

  if (params.includes("meeting-notification=true")) {
    return <MeetingNotificationOverlay />;
  }

  // Before MainApp: it reports the onboarding state, which only the dictation
  // window and the control panel may do.
  if (isAgentWindow()) {
    return (
      <Suspense fallback={null}>
        <AgentWindow />
      </Suspense>
    );
  }

  return <MainApp />;
}

function MainApp() {
  const isControlPanel = isControlPanelWindow();
  // Covers every surface this window hosts.
  useControlPanelWindowDrag(isControlPanel);

  useEffect(() => {
    // Dictation supplies startup preferences, including on a hidden launch.
    // Opening the control panel can retry a destination that was unavailable.
    const { noteFilesEnabled, noteFilesPath } = useSettingsStore.getState();
    void window.electronAPI?.noteFilesSetEnabled?.(noteFilesEnabled, noteFilesPath || undefined, {
      startup: true,
    });
  }, []);

  useEffect(() => {
    if (isControlPanel) import("./components/ControlPanel.tsx").catch(() => {});
  }, [isControlPanel]);

  useEffect(() => {
    // There is no onboarding or sign-in in this build: the normal app is the
    // only route, so release main's startup gate as soon as it renders. Main
    // waits for the window mode before showing the control panel, keeps
    // hotkeys and popups suppressed until onboarding is reported inactive,
    // and starts the protected macOS features (Globe key, text monitor) on
    // the readiness signal.
    if (isControlPanel) void window.electronAPI?.setOnboardingWindowMode?.("restore");
    void window.electronAPI?.setOnboardingActive?.(false);
    window.electronAPI?.markMacAccessibilityFeaturesReady?.();
  }, [isControlPanel]);

  return isControlPanel ? (
    <Suspense fallback={<LoadingFallback />}>
      <SettingsHost>
        {(settingsNavigation) => <ControlPanel settingsNavigation={settingsNavigation} />}
      </SettingsHost>
      <BackgroundModelDownloadTray />
    </Suspense>
  ) : (
    <App />
  );
}

function LoadingFallback({ message, error = false, action }) {
  const { t } = useTranslation();
  const fallbackMessage = message || t("common.loading");

  return (
    <div className="min-h-screen bg-surface-primary flex items-center justify-center">
      <div className="flex flex-col items-center gap-4 animate-[scale-in_300ms_ease-out]">
        <svg
          viewBox="0 0 1024 1024"
          className="w-12 h-12 drop-shadow-[0_2px_8px_rgba(37,99,235,0.18)] dark:drop-shadow-[0_2px_12px_rgba(100,149,237,0.25)]"
          aria-label="OpenWhispr"
        >
          <rect width="1024" height="1024" rx="241" fill="#2056DF" />
          <circle cx="512" cy="512" r="314" fill="#2056DF" stroke="white" strokeWidth="74" />
          <path d="M512 383V641" stroke="white" strokeWidth="74" strokeLinecap="round" />
          <path d="M627 457V568" stroke="white" strokeWidth="74" strokeLinecap="round" />
          <path d="M397 457V568" stroke="white" strokeWidth="74" strokeLinecap="round" />
        </svg>
        {!error && (
          <div className="w-7 h-7 rounded-full border-[2.5px] border-transparent border-t-brand-solid animate-[spinner-rotate_0.8s_cubic-bezier(0.4,0,0.2,1)_infinite] motion-reduce:animate-none motion-reduce:border-t-text-secondary motion-reduce:opacity-50" />
        )}
        {fallbackMessage && (
          <p className="text-[13px] font-medium text-secondary dark:text-primary/60 tracking-[-0.01em]">
            {fallbackMessage}
          </p>
        )}
        {action}
      </div>
    </div>
  );
}
