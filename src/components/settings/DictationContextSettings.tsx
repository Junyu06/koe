import { useTranslation } from "react-i18next";
import { useSettingsStore, type DictationContextScreenScope } from "../../stores/settingsStore";
import { Toggle } from "../ui/toggle";
import { Input } from "../ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow, SettingsPanel, SettingsPanelRow, SectionHeader } from "../ui/SettingsSection";

const SCOPES: DictationContextScreenScope[] = ["window", "cursor", "all"];

function clampInt(value: string, min: number, max: number, fallback: number): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** What cleanup may look at besides the transcript. */
export default function DictationContextSettings() {
  const { t } = useTranslation();
  const s = useSettingsStore();
  const screenOff = !s.dictationContextScreenEnabled;

  return (
    <div>
      <SectionHeader
        title={t("settingsPage.general.dictationContext.title")}
        description={t("settingsPage.general.dictationContext.description")}
      />
      <SettingsPanel>
        <SettingsPanelRow>
          <SettingsRow
            label={t("settingsPage.general.dictationContext.screen")}
            description={t("settingsPage.general.dictationContext.screenDescription")}
          >
            <Toggle
              ariaLabel={t("settingsPage.general.dictationContext.screen")}
              checked={s.dictationContextScreenEnabled}
              onChange={s.setDictationContextScreenEnabled}
            />
          </SettingsRow>
        </SettingsPanelRow>
        <SettingsPanelRow>
          <SettingsRow
            label={t("settingsPage.general.dictationContext.scope")}
            description={t("settingsPage.general.dictationContext.scopeDescription")}
          >
            <Select
              value={s.dictationContextScreenScope}
              onValueChange={(value) =>
                s.setDictationContextScreenScope(value as DictationContextScreenScope)
              }
              disabled={screenOff}
            >
              <SelectTrigger className="w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SCOPES.map((scope) => (
                  <SelectItem key={scope} value={scope}>
                    {t(`settingsPage.general.dictationContext.scopes.${scope}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingsRow>
        </SettingsPanelRow>
        <SettingsPanelRow>
          <SettingsRow
            label={t("settingsPage.general.dictationContext.previous")}
            description={t("settingsPage.general.dictationContext.previousDescription")}
          >
            <Toggle
              ariaLabel={t("settingsPage.general.dictationContext.previous")}
              checked={s.dictationContextIncludePrevious}
              onChange={s.setDictationContextIncludePrevious}
              disabled={screenOff}
            />
          </SettingsRow>
        </SettingsPanelRow>
        <SettingsPanelRow>
          <SettingsRow
            label={t("settingsPage.general.dictationContext.visionModel")}
            description={t("settingsPage.general.dictationContext.visionModelDescription")}
          >
            <Input
              dir="ltr"
              className="w-56"
              value={s.dictationContextVisionModel}
              placeholder={t("settingsPage.general.dictationContext.visionModelPlaceholder")}
              onChange={(e) => s.setDictationContextVisionModel(e.target.value)}
              disabled={screenOff}
            />
          </SettingsRow>
        </SettingsPanelRow>
        <SettingsPanelRow>
          <SettingsRow
            label={t("settingsPage.general.dictationContext.maxEdge")}
            description={t("settingsPage.general.dictationContext.maxEdgeDescription")}
          >
            <Input
              dir="ltr"
              className="w-28"
              type="number"
              min={512}
              max={2048}
              step={64}
              value={s.dictationContextMaxEdge}
              onChange={(e) =>
                s.setDictationContextMaxEdge(clampInt(e.target.value, 512, 2048, 1280))
              }
              disabled={screenOff}
            />
          </SettingsRow>
        </SettingsPanelRow>
        <SettingsPanelRow>
          <SettingsRow
            label={t("settingsPage.general.dictationContext.timeout")}
            description={t("settingsPage.general.dictationContext.timeoutDescription")}
          >
            <Input
              dir="ltr"
              className="w-28"
              type="number"
              min={0}
              max={20000}
              step={500}
              value={s.dictationContextTimeoutMs}
              onChange={(e) =>
                s.setDictationContextTimeoutMs(clampInt(e.target.value, 0, 20000, 4000))
              }
              disabled={screenOff}
            />
          </SettingsRow>
        </SettingsPanelRow>
        <SettingsPanelRow>
          <SettingsRow
            label={t("settingsPage.general.dictationContext.switches")}
            description={t("settingsPage.general.dictationContext.switchesDescription")}
          >
            <Toggle
              ariaLabel={t("settingsPage.general.dictationContext.switches")}
              checked={s.dictationContextSwitchesEnabled}
              onChange={s.setDictationContextSwitchesEnabled}
            />
          </SettingsRow>
        </SettingsPanelRow>
        <SettingsPanelRow>
          <SettingsRow
            label={t("settingsPage.general.dictationContext.recent")}
            description={t("settingsPage.general.dictationContext.recentDescription")}
          >
            <Toggle
              ariaLabel={t("settingsPage.general.dictationContext.recent")}
              checked={s.dictationContextRecentEnabled}
              onChange={s.setDictationContextRecentEnabled}
            />
          </SettingsRow>
        </SettingsPanelRow>
      </SettingsPanel>
    </div>
  );
}
