import { memo, useState } from "react";
import { useStore } from "zustand";
import { useTranslation } from "react-i18next";
import { useScreenRecordingPermission } from "../../hooks/useScreenRecordingPermission";
import { providerSupportsImages } from "../../services/ai/inferenceProviders";
import { screenBriefProviderId } from "../../services/dictationContext";
import { useSettingsStore, type DictationContextScreenScope } from "../../stores/settingsStore";
import { type SettingsNavigationStore } from "../../stores/settingsNavigationStore";
import { AlertTriangle, HelpCircle, Monitor } from "../icons";
import { Button } from "../ui/button";
import PermissionCard from "../ui/PermissionCard";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { SectionHeader, SettingsPanel, SettingsPanelRow, SettingsRow } from "../ui/SettingsSection";
import { Toggle } from "../ui/toggle";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import InferenceConfigEditor from "./InferenceConfigEditor";
import { KeepAlive } from "./KeepAlive";

const SCOPES: DictationContextScreenScope[] = ["window", "cursor", "all"];
const copy = "settingsPage.visionModel";

function ScreenPermission() {
  const { t } = useTranslation();
  const permission = useScreenRecordingPermission();
  if (!permission.isMacOS || !permission.loaded || !permission.supported) return null;
  if (permission.granted && !permission.needsRelaunch) return null;
  return (
    <PermissionCard
      icon={Monitor}
      title={t(`${copy}.permissionTitle`)}
      description={t(`${copy}.permissionDescription`)}
      granted={permission.granted}
      onRequest={() => void permission.request()}
      buttonText={t("settingsPage.permissions.grantAccess")}
      hint={permission.needsRelaunch ? t(`${copy}.relaunchHint`) : undefined}
    />
  );
}

// Everything the screenshot brief uses: whether to look at the screen, what to
// capture, and which model reads it (cleanup's own until switched on).
const VisionModelSettings = memo(function VisionModelSettings() {
  const { t } = useTranslation();
  const [helpOpen, setHelpOpen] = useState(false);
  const s = useSettingsStore();
  const screenOn = s.dictationContextScreenEnabled;
  const separate = s.useDictationCleanupVisionModel;
  const cannotReadImages =
    screenOn && !separate && !providerSupportsImages(screenBriefProviderId(s));

  return (
    <div className="space-y-4">
      <SectionHeader
        title={t("settingsModal.sections.visionModel.label")}
        description={t("settingsModal.sections.visionModel.description")}
      />
      <SettingsPanel>
        <SettingsPanelRow>
          <SettingsRow
            label={t(`${copy}.screen`)}
            description={
              <span className="inline-flex items-center gap-1">
                {t(`${copy}.screenDescription`)}
                <button
                  type="button"
                  aria-label={t(`${copy}.help`)}
                  onClick={() => setHelpOpen(true)}
                  className="rounded text-secondary hover:text-primary"
                >
                  <HelpCircle aria-hidden className="size-3.5" />
                </button>
              </span>
            }
          >
            <Toggle
              ariaLabel={t(`${copy}.screen`)}
              checked={screenOn}
              onChange={s.setDictationContextScreenEnabled}
            />
          </SettingsRow>
        </SettingsPanelRow>
        {screenOn && (
          <>
            <SettingsPanelRow>
              <SettingsRow label={t(`${copy}.scope`)}>
                <Select
                  value={s.dictationContextScreenScope}
                  onValueChange={(value) =>
                    s.setDictationContextScreenScope(value as DictationContextScreenScope)
                  }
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
              <SettingsRow
                label={t(`${copy}.previous`)}
                description={t(`${copy}.previousDescription`)}
              >
                <Toggle
                  ariaLabel={t(`${copy}.previous`)}
                  checked={s.dictationContextIncludePrevious}
                  onChange={s.setDictationContextIncludePrevious}
                />
              </SettingsRow>
            </SettingsPanelRow>
          </>
        )}
      </SettingsPanel>

      {screenOn && <ScreenPermission />}

      {/* Laid out like Language model: its own switch card, then the same picker. */}
      {screenOn && (
        <div className="space-y-4">
          <SettingsPanel>
            <SettingsPanelRow>
              <SettingsRow
                label={t(`${copy}.separate`)}
                description={separate ? undefined : t(`${copy}.sameAsLanguageModel`)}
              >
                <Toggle
                  ariaLabel={t(`${copy}.separate`)}
                  checked={separate}
                  onChange={s.setUseDictationCleanupVisionModel}
                />
              </SettingsRow>
            </SettingsPanelRow>
          </SettingsPanel>
          {cannotReadImages && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-amber/30 bg-amber/5 p-3 text-xs text-primary"
            >
              <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0 text-amber" />
              <span>{t(`${copy}.noImageSupport`)}</span>
            </div>
          )}
          {separate && (
            <InferenceConfigEditor
              scope="dictationCleanupVision"
              allowedModes={["providers", "self-hosted"]}
            />
          )}
        </div>
      )}

      <Dialog open={helpOpen} onOpenChange={setHelpOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t(`${copy}.screen`)}</DialogTitle>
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
