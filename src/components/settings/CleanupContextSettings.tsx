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
  const [help, setHelp] = useState<typeof recent | typeof screen | null>(null);
  const s = useSettingsStore();
  const screenOn = s.dictationContextScreenEnabled;
  const cannotReadImages = screenOn && !cleanupReadsImages(s);

  // A row's one-line description followed by its "?" button.
  const describe = (section: typeof recent | typeof screen) => (
    <span className="inline-flex items-center gap-1">
      {t(`${section}.description`)}
      <button
        type="button"
        aria-label={t(`${section}.help`)}
        onClick={() => setHelp(section)}
        className="rounded text-secondary hover:text-primary"
      >
        <HelpCircle aria-hidden className="size-3.5" />
      </button>
    </span>
  );

  return (
    <div className="space-y-4">
      <SettingsPanel>
        <SettingsPanelRow>
          <SettingsRow label={t(`${recent}.label`)} description={describe(recent)}>
            <Toggle
              ariaLabel={t(`${recent}.label`)}
              checked={s.dictationContextRecentEnabled}
              onChange={s.setDictationContextRecentEnabled}
            />
          </SettingsRow>
        </SettingsPanelRow>
        <SettingsPanelRow>
          <SettingsRow label={t(`${screen}.label`)} description={describe(screen)}>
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
                  <SelectTrigger className="w-48" aria-label={t(`${screen}.scope`)}>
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

      <Dialog open={help !== null} onOpenChange={(open) => !open && setHelp(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{help && t(`${help}.label`)}</DialogTitle>
            <DialogDescription>{help && t(`${help}.helpBody`)}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" onClick={() => setHelp(null)}>
              {t("common.close")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
