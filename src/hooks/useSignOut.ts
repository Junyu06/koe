import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { signOut } from "../lib/auth";
import { syncService } from "../services/SyncService.js";
import type { ConfirmDialogState, AlertDialogState } from "./useDialogs";
import logger from "../utils/logger";

interface SignOutDialogs {
  showConfirmDialog: (options: Omit<ConfirmDialogState, "open">) => void;
  showAlertDialog: (options: Omit<AlertDialogState, "open">) => void;
}

/** Sign out from anywhere in the control panel, asking first when it would end a meeting recording. */
export function useSignOut({ showAlertDialog }: SignOutDialogs): {
  requestSignOut: () => void;
  isSigningOut: boolean;
} {
  const { t } = useTranslation();
  const [isSigningOut, setIsSigningOut] = useState(false);

  const performSignOut = useCallback(async () => {
    setIsSigningOut(true);
    try {
      // Clear account-scoped renderer/session state before ending the session.
      // Workspace-owned rows remain cached behind their membership boundary.
      await syncService.purgeTeamSpacesForSignOut();
      await signOut();
      window.location.reload();
    } catch (error) {
      logger.error("Sign out failed", error, "auth");
      showAlertDialog({
        title: t("settingsPage.account.signOut.failedTitle"),
        description: t("settingsPage.account.signOut.failedDescription"),
      });
    } finally {
      setIsSigningOut(false);
    }
  }, [showAlertDialog, t]);

  const requestSignOut = useCallback(() => {
    void performSignOut();
  }, [performSignOut]);

  return { requestSignOut, isSigningOut };
}
