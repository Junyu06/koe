import { memo } from "react";
import { useStore } from "zustand";
import { useTranslation } from "react-i18next";
import { useSettingsStore } from "../../stores/settingsStore";
import { type SettingsNavigationStore } from "../../stores/settingsNavigationStore";
import { Toggle } from "../ui/toggle";
import { SectionHeader, SettingsPanel, SettingsPanelRow, SettingsRow } from "../ui/SettingsSection";
import InferenceConfigEditor from "./InferenceConfigEditor";
import { KeepAlive } from "./KeepAlive";

// The screenshot brief runs on the cleanup model until the user switches this
// on; the override offers BYOK providers only (see dictationCleanupVision).
const VisionModelSettings = memo(function VisionModelSettings() {
  const { t } = useTranslation();
  const enabled = useSettingsStore((s) => s.useDictationCleanupVisionModel);
  const setEnabled = useSettingsStore((s) => s.setUseDictationCleanupVisionModel);

  return (
    <div className="space-y-4">
      <SectionHeader
        title={t("settingsModal.sections.visionModel.label")}
        description={t("settingsModal.sections.visionModel.description")}
      />
      <SettingsPanel>
        <SettingsPanelRow>
          <SettingsRow
            label={t("settingsPage.visionModel.separate")}
            description={enabled ? undefined : t("settingsPage.visionModel.sameAsCleanup")}
          >
            <Toggle
              ariaLabel={t("settingsPage.visionModel.separate")}
              checked={enabled}
              onChange={setEnabled}
            />
          </SettingsRow>
        </SettingsPanelRow>
      </SettingsPanel>
      {enabled && (
        <InferenceConfigEditor scope="dictationCleanupVision" allowedModes={["providers"]} />
      )}
    </div>
  );
});

export default function VisionModelKeepAlive({
  navigation,
}: {
  navigation: SettingsNavigationStore;
}) {
  const active = useStore(navigation, (state) => state.section === "visionModel");
  return (
    <KeepAlive active={active}>
      <VisionModelSettings />
    </KeepAlive>
  );
}
