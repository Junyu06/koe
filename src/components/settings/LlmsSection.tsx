import { memo } from "react";
import { useStore } from "zustand";
import { useTranslation } from "react-i18next";
import { useSettingsStore } from "../../stores/settingsStore";
import { SectionHeader } from "../ui/SettingsSection";
import { useToast } from "../ui/useToast";
import PromptStudio from "../ui/PromptStudio";
import DictationCleanupSettings from "./DictationCleanupSettings";
import DictationContextSettings from "./DictationContextSettings";
import GpuDeviceSelector from "./GpuDeviceSelector";
import { KeepAlive } from "./KeepAlive";
import { LocalOffInstalledModels } from "./LocalOffInstalledModels";
import type { InferenceMode } from "../../types/electron";
import { type SettingsNavigationStore } from "../../stores/settingsNavigationStore";

const CLEANUP_MODE_TOAST_KEY: Record<InferenceMode, string> = {
  openwhispr: "switchedCloud",
  providers: "switchedProviders",
  local: "switchedLocal",
  "self-hosted": "switchedSelfHosted",
  enterprise: "switchedEnterprise",
};

function CleanupSettings() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const useCleanupModel = useSettingsStore((settings) => settings.useCleanupModel);
  const setUseCleanupModel = useSettingsStore((settings) => settings.setUseCleanupModel);

  const handleCleanupModeChange = (mode: InferenceMode) => {
    const toastKey = CLEANUP_MODE_TOAST_KEY[mode];
    toast({
      title: t(`settingsPage.aiModels.toasts.${toastKey}.title`),
      description: t(`settingsPage.aiModels.toasts.${toastKey}.description`),
      variant: "success",
      duration: 3000,
    });
  };

  return (
    <div className="space-y-6">
      <DictationCleanupSettings
        enabled={useCleanupModel}
        onEnabledChange={setUseCleanupModel}
        onModeChange={handleCleanupModeChange}
      >
        <GpuDeviceSelector purpose="intelligence" />
      </DictationCleanupSettings>
      {useCleanupModel && <DictationContextSettings />}
      <div className="border-t border-default/70 pt-6">
        <SectionHeader
          title={t("settingsPage.prompts.title")}
          description={t("settingsPage.prompts.description")}
        />
        <PromptStudio />
      </div>
    </div>
  );
}

const LlmsTabs = memo(function LlmsTabs() {
  const { t } = useTranslation();

  return (
    <div className="space-y-4">
      <SectionHeader
        title={t("settingsPage.llms.title")}
        description={t("settingsPage.llms.description")}
      />
      <CleanupSettings />
      <LocalOffInstalledModels scope="llm" />
    </div>
  );
});

export default function LlmsKeepAlive({ navigation }: { navigation: SettingsNavigationStore }) {
  const active = useStore(navigation, (state) => state.section === "llms");
  return (
    <KeepAlive active={active}>
      <LlmsTabs />
    </KeepAlive>
  );
}
