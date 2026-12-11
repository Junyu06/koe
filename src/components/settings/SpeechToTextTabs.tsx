import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SectionHeader } from "../ui/SettingsSection";
import { LocalOffInstalledModels } from "./LocalOffInstalledModels";

export default function SpeechToTextTabs({ dictation }: { dictation: ReactNode }) {
  const { t } = useTranslation();

  return (
    <div className="space-y-4">
      <SectionHeader
        title={t("settingsPage.speechToText.title")}
        description={t("settingsPage.speechToText.description")}
      />
      {dictation}
      <LocalOffInstalledModels scope="transcription" />
    </div>
  );
}
