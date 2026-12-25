import { useState } from "react";
import { useTranslation } from "react-i18next";

import ConfirmationModal from "@/components/ConfirmationModal";
import { Button } from "@/components/ui/button";
import { useFlash } from "@/hooks/use-flash";
import { useToast } from "@/hooks/use-toast";
import type { AboutTabResponse } from "@/lib/api/get";
import { useConfirmTrialMutation } from "@/lib/api/set";
import { usePermissions } from "@/lib/api/users";

export default function ConfirmTrial({
  data,
  showMode = false,
}: {
  data: Pick<AboutTabResponse, "trial_id" | "boot_mode" | "version">;
  showMode?: boolean;
}) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { admin } = usePermissions();
  const { isFlashing, firmwareUpdateMutation } = useFlash();
  const confirm = useConfirmTrialMutation();
  const [selected, setSelected] = useState<string | null>(null);
  const id = data.trial_id;
  if (!admin || data.boot_mode !== "trial" || !id) return null;

  const disabled =
    isFlashing || firmwareUpdateMutation.isPending || confirm.isPending;
  const submit = async () => {
    if (disabled || selected !== id) return;
    setSelected(null);
    try {
      await confirm.mutateAsync(id);
      toast({ title: t("about.trialSaved") });
    } catch {
      toast({ title: t("about.trialFailed"), variant: "destructive" });
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-3">
      {showMode && (
        <span className="font-semibold text-amber-800 dark:text-amber-300">
          {t("about.trial")}
        </span>
      )}
      <Button
        type="button"
        className="h-auto min-h-9"
        disabled={disabled}
        isLoading={confirm.isPending}
        onClick={() => setSelected(id)}
      >
        {t("about.keepTrial")}
      </Button>
      <ConfirmationModal
        isOpen={!disabled && selected === id}
        onClose={() => setSelected(null)}
        onConfirm={() => void submit()}
        title={t("about.keepTrialTitle")}
        message={t("about.keepTrialDescription", {
          version: data.version.replace(/^v+/i, ""),
        })}
        confirmLabel={t("about.keepTrial")}
      />
    </div>
  );
}
