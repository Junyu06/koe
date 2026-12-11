import { useTranslation } from "react-i18next";
import { useSettingsStore } from "../../stores/settingsStore";
import { SettingsPanel, SettingsPanelRow, SettingsRow } from "../ui/SettingsSection";
import { Toggle } from "../ui/toggle";

const copy = "settingsPage.llms.recentContext";

/** One switch for what cleanup may read besides the screen: recent dictations and window switches. */
export default function RecentContextSetting() {
  const { t } = useTranslation();
  const enabled = useSettingsStore((s) => s.dictationContextRecentEnabled);
  const setEnabled = useSettingsStore((s) => s.setDictationContextRecentEnabled);

  return (
    <SettingsPanel>
      <SettingsPanelRow>
        <SettingsRow label={t(`${copy}.label`)} description={t(`${copy}.description`)}>
          <Toggle ariaLabel={t(`${copy}.label`)} checked={enabled} onChange={setEnabled} />
        </SettingsRow>
      </SettingsPanelRow>
    </SettingsPanel>
  );
}
