import type { ReactElement, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Sparkles } from "../icons";
import { Button } from "./button";

interface UpsellBarProps {
  message: string;
  // Without it the bar has no button, for someone who can't buy the plan themselves.
  onUpgrade?: () => void;
  // A bar for something a plan can't unlock (a sign-in, lost access) swaps the sparkle.
  icon?: ReactNode;
}

export function UpsellBar({ message, onUpgrade, icon }: UpsellBarProps): ReactElement {
  const { t } = useTranslation();
  return (
    <div
      className={`flex items-center gap-3 rounded-lg border border-brand-solid/20 dark:border-brand-solid/30 bg-brand-solid/5 dark:bg-brand-solid/10 ps-3.5 py-2 ${onUpgrade ? "pe-2" : "pe-3.5"}`}
    >
      {icon ?? <Sparkles size={15} className="shrink-0 text-brand-solid" />}
      <p className="flex-1 min-w-0 text-xs text-primary/85 leading-relaxed">{message}</p>
      {onUpgrade && (
        <Button size="sm" onClick={onUpgrade} className="shrink-0">
          {t("integrations.api.viewPlans")}
        </Button>
      )}
    </div>
  );
}
