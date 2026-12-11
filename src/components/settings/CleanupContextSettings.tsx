import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useScreenRecordingPermission } from "../../hooks/useScreenRecordingPermission";
import { cleanupReadsImages } from "../../services/dictationContext";
import { useSettingsStore, type DictationContextScreenScope } from "../../stores/settingsStore";
import { AlertTriangle, HelpCircle, Monitor } from "../icons";
import { Button } from "../ui/button";
import PermissionCard from "../ui/PermissionCard";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsPanel, SettingsPanelRow, SettingsRow } from "../ui/SettingsSection";
import { Toggle } from "../ui/toggle";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";

const SCOPES: DictationContextScreenScope[] = ["window", "cursor", "all"];
const recent = "settingsPage.llms.recentContext";
const screen = "settingsPage.llms.screenContext";

function ScreenPermission() {
  const { t } = useTranslation();
  const permission = useScreenRecordingPermission();
  if (!permission.isMacOS || !permission.loaded || !permission.supported) return null;
  if (permission.granted && !permission.needsRelaunch) return null;
  return (
    <PermissionCard
      icon={Monitor}
      title={t(`${screen}.permissionTitle`)}
      description={t(`${screen}.permissionDescription`)}
      granted={permission.granted}
      onRequest={() => void permission.request()}
      buttonText={t("settingsPage.permissions.grantAccess")}
      hint={permission.needsRelaunch ? t(`${screen}.relaunchHint`) : undefined}
    />
  );
}

/**
 * What cleanup may read besides the transcript: recent dictations and window
 * switches, and screenshots sent to the language model with the words.
 */
export default function CleanupContextSettings() {
  const { t } = useTranslation();
  const [helpOpen, setHelpOpen] = useState(false);
  const s = useSettingsStore();
  const screenOn = s.dictationContextScreenEnabled;
  const cannotReadImages = screenOn && !cleanupReadsImages(s);

  return (
    <div className="space-y-4">
      <SettingsPanel>
        <SettingsPanelRow>
          <SettingsRow label={t(`${recent}.label`)} description={t(`${recent}.description`)}>
            <Toggle
              ariaLabel={t(`${recent}.label`)}
              checked={s.dictationContextRecentEnabled}
              onChange={s.setDictationContextRecentEnabled}
            />
          </SettingsRow>
        </SettingsPanelRow>
        <SettingsPanelRow>
          <SettingsRow
            label={t(`${screen}.label`)}
            description={
              <span className="inline-flex items-center gap-1">
                {t(`${screen}.description`)}
                <button
                  type="button"
                  aria-label={t(`${screen}.help`)}
                  onClick={() => setHelpOpen(true)}
                  className="rounded text-secondary hover:text-primary"
                >
                  <HelpCircle aria-hidden className="size-3.5" />
                </button>
              </span>
            }
          >
            <Toggle
              ariaLabel={t(`${screen}.label`)}
              checked={screenOn}
              onChange={s.setDictationContextScreenEnabled}
            />
          </SettingsRow>
        </SettingsPanelRow>
        {screenOn && (
          <>
            <SettingsPanelRow>
              <SettingsRow label={t(`${screen}.scope`)}>
                <Select
                  value={s.dictationContextScreenScope}
                  onValueChange={(value) =>
                    s.setDictationContextScreenScope(value as DictationContextScreenScope)
                  }
                >
                  <SelectTrigger className="w-44" aria-label={t(`${screen}.scope`)}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SCOPES.map((scope) => (
                      <SelectItem key={scope} value={scope}>
                        {t(`${screen}.scopes.${scope}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </SettingsRow>
            </SettingsPanelRow>
            <SettingsPanelRow>
              <SettingsRow
                label={t(`${screen}.previous`)}
                description={t(`${screen}.previousDescription`)}
              >
                <Toggle
                  ariaLabel={t(`${screen}.previous`)}
                  checked={s.dictationContextIncludePrevious}
                  onChange={s.setDictationContextIncludePrevious}
                />
              </SettingsRow>
            </SettingsPanelRow>
          </>
        )}
      </SettingsPanel>

      {screenOn && <ScreenPermission />}

      {cannotReadImages && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-amber/30 bg-amber/5 p-3 text-xs text-primary"
        >
          <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0 text-amber" />
          <span>{t(`${screen}.noImageSupport`)}</span>
        </div>
      )}

      <Dialog open={helpOpen} onOpenChange={setHelpOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t(`${screen}.label`)}</DialogTitle>
            <DialogDescription>{t(`${screen}.helpScreen`)}</DialogDescription>
          </DialogHeader>
          <p className="text-sm text-secondary">{t(`${screen}.helpPrevious`)}</p>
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
