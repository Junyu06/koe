import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useSettingsStore, type DictationContextScreenScope } from "../../stores/settingsStore";
import { HelpCircle } from "../icons";
import { Button } from "../ui/button";
import { Toggle } from "../ui/toggle";
import { Input } from "../ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow, SettingsPanel, SettingsPanelRow } from "../ui/SettingsSection";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";

const SCOPES: DictationContextScreenScope[] = ["window", "cursor", "all"];
const copy = "settingsPage.aiModels.cleanupContext";

/** What cleanup may look at besides the transcript. */
export default function DictationContextSettings() {
  const { t } = useTranslation();
  const s = useSettingsStore();
  const [helpOpen, setHelpOpen] = useState(false);
  const screenOff = !s.dictationContextScreenEnabled;

  return (
    <div>
      <div className="mb-3 flex items-center gap-1">
        <h3 className="text-xs font-semibold text-primary tracking-tight">{t(`${copy}.title`)}</h3>
        <button
          type="button"
          aria-label={t(`${copy}.help`)}
          onClick={() => setHelpOpen(true)}
          className="rounded text-secondary hover:text-primary"
        >
          <HelpCircle aria-hidden className="size-3.5" />
        </button>
      </div>
      <SettingsPanel>
        <SettingsPanelRow>
          <SettingsRow label={t(`${copy}.screen`)} description={t(`${copy}.screenDescription`)}>
            <Toggle
              ariaLabel={t(`${copy}.screen`)}
              checked={s.dictationContextScreenEnabled}
              onChange={s.setDictationContextScreenEnabled}
            />
          </SettingsRow>
        </SettingsPanelRow>
        <SettingsPanelRow>
          <SettingsRow label={t(`${copy}.scope`)}>
            <Select
              value={s.dictationContextScreenScope}
              onValueChange={(value) =>
                s.setDictationContextScreenScope(value as DictationContextScreenScope)
              }
              disabled={screenOff}
            >
              <SelectTrigger className="w-44" aria-label={t(`${copy}.scope`)}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SCOPES.map((scope) => (
                  <SelectItem key={scope} value={scope}>
                    {t(`${copy}.scopes.${scope}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingsRow>
        </SettingsPanelRow>
        <SettingsPanelRow>
          <SettingsRow label={t(`${copy}.previous`)}>
            <Toggle
              ariaLabel={t(`${copy}.previous`)}
              checked={s.dictationContextIncludePrevious}
              onChange={s.setDictationContextIncludePrevious}
              disabled={screenOff}
            />
          </SettingsRow>
        </SettingsPanelRow>
        <SettingsPanelRow>
          <SettingsRow label={t(`${copy}.visionModel`)}>
            <Input
              dir="ltr"
              className="w-56"
              aria-label={t(`${copy}.visionModel`)}
              value={s.dictationContextVisionModel}
              placeholder={t(`${copy}.visionModelPlaceholder`)}
              onChange={(e) => s.setDictationContextVisionModel(e.target.value)}
              disabled={screenOff}
            />
          </SettingsRow>
        </SettingsPanelRow>
        <SettingsPanelRow>
          <SettingsRow label={t(`${copy}.switches`)}>
            <Toggle
              ariaLabel={t(`${copy}.switches`)}
              checked={s.dictationContextSwitchesEnabled}
              onChange={s.setDictationContextSwitchesEnabled}
            />
          </SettingsRow>
        </SettingsPanelRow>
        <SettingsPanelRow>
          <SettingsRow label={t(`${copy}.recent`)}>
            <Toggle
              ariaLabel={t(`${copy}.recent`)}
              checked={s.dictationContextRecentEnabled}
              onChange={s.setDictationContextRecentEnabled}
            />
          </SettingsRow>
        </SettingsPanelRow>
      </SettingsPanel>

      <Dialog open={helpOpen} onOpenChange={setHelpOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t(`${copy}.title`)}</DialogTitle>
            <DialogDescription>{t(`${copy}.helpScreen`)}</DialogDescription>
          </DialogHeader>
          <p className="text-sm text-secondary">{t(`${copy}.helpPrevious`)}</p>
          <DialogFooter>
            <Button type="button" onClick={() => setHelpOpen(false)}>
              {t("common.close")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
