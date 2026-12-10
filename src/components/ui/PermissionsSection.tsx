import { useTranslation } from "react-i18next";
import { Mic, Shield } from "../icons";
import PermissionCard from "./PermissionCard";
import MicPermissionWarning from "./MicPermissionWarning";
import PasteToolsInfo from "./PasteToolsInfo";
import { needsLinuxPasteToolGuidance } from "../../utils/linuxPasteTools";
import type { UsePermissionsReturn } from "../../hooks/usePermissions";

interface PermissionsSectionProps {
  permissions: UsePermissionsReturn;
}

export default function PermissionsSection({ permissions }: PermissionsSectionProps) {
  const { t } = useTranslation();
  const platform = permissions.pasteToolsInfo?.platform;
  const isMacOS = platform === "darwin";

  return (
    <>
      <div className="space-y-1.5">
        <PermissionCard
          icon={Mic}
          title={t("onboarding.permissions.microphoneTitle")}
          description={t("onboarding.permissions.microphoneDescription")}
          granted={permissions.micPermissionGranted}
          onRequest={permissions.requestMicPermission}
          buttonText={t("onboarding.permissions.grantAccess")}
        />

        {isMacOS && (
          <PermissionCard
            icon={Shield}
            title={t("onboarding.permissions.accessibilityTitle")}
            description={t("onboarding.permissions.accessibilityDescription")}
            granted={permissions.accessibilityPermissionGranted}
            onRequest={permissions.requestAccessibilityPermission}
            buttonText={t("onboarding.permissions.grantAccess")}
            badge={t("onboarding.permissions.recommended")}
            hint={
              permissions.accessibilityTroubleshooting
                ? t("onboarding.permissions.accessibilityTroubleshooting")
                : undefined
            }
          />
        )}
      </div>

      {!permissions.micPermissionGranted && permissions.micPermissionError && (
        <MicPermissionWarning
          error={permissions.micPermissionError}
          onOpenSoundSettings={permissions.openSoundInputSettings}
          onOpenPrivacySettings={permissions.openMicPrivacySettings}
        />
      )}

      {platform === "linux" &&
        permissions.pasteToolsInfo &&
        needsLinuxPasteToolGuidance(permissions.pasteToolsInfo) && (
          <PasteToolsInfo
            pasteToolsInfo={permissions.pasteToolsInfo}
            isChecking={permissions.isCheckingPasteTools}
            onCheck={permissions.checkPasteToolsAvailability}
          />
        )}
    </>
  );
}
