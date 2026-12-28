import { useIsMutating } from "@tanstack/react-query";
import { createLazyFileRoute } from "@tanstack/react-router";
import { Suspense, useState } from "react";
import { useTranslation } from "react-i18next";

import ConfirmationModal from "@/components/ConfirmationModal";
import RebootModal from "@/components/RebootModal";
import AboutSkeleton from "@/components/skeletons/about";
import SystemAbout from "@/components/SystemAbout";
import SystemTime from "@/components/SystemTime";
import TabView from "@/components/TabView";
import { Button } from "@/components/ui/button";
import { useFlash } from "@/hooks/use-flash";
import { useToast } from "@/hooks/use-toast";
import { errorText } from "@/lib/api/error-text";
import {
  useRebootBMCMutation,
  useReloadBMCMutation,
  useShutdownBMCMutation,
} from "@/lib/api/set";
import { usePermissions } from "@/lib/api/users";

export const Route = createLazyFileRoute("/_tabLayout/settings/")({
  component: SystemSettings,
});

function SystemSettings() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { admin, node_power } = usePermissions();
  const { isFlashing } = useFlash();
  const confirming = useIsMutating({ mutationKey: ["confirmTrial"] }) > 0;
  const [rebootModalOpened, setRebootModalOpened] = useState(false);
  const [shutdownModalOpened, setShutdownModalOpened] = useState(false);
  const { mutate: mutateRebootBMC, isPending: rebootPending } =
    useRebootBMCMutation();
  const { mutate: mutateReloadBMC, isPending: reloadPending } =
    useReloadBMCMutation();
  const shutdown = useShutdownBMCMutation();
  const busy =
    confirming || rebootPending || reloadPending || shutdown.isPending;
  const canShutdown = admin && !busy && !isFlashing;

  const handleShutdown = () => {
    setShutdownModalOpened(false);
    if (!canShutdown) return;
    shutdown.mutate(undefined, {
      onError: (error) => {
        toast({
          title: t("settings.shutdownFailed"),
          description: errorText(error),
          variant: "destructive",
        });
      },
    });
  };

  const handleRebootBMC = () => {
    setRebootModalOpened(false);
    mutateRebootBMC(undefined, {
      onSuccess: () => {
        toast({
          title: t("settings.rebootButton"),
          description: t("settings.rebootSuccess"),
        });
      },
      onError: (e) => {
        toast({
          title: t("settings.rebootFailed"),
          description: e.message,
          variant: "destructive",
        });
      },
    });
  };

  const handleReloadBMC = () => {
    mutateReloadBMC(undefined, {
      onSuccess: () => {
        toast({
          title: t("settings.reloadDaemonButton"),
          description: t("settings.reloadDaemonSuccess"),
        });
      },
      onError: (e) => {
        toast({
          title: t("settings.reloadDaemonFailed"),
          description: e.message,
          variant: "destructive",
        });
      },
    });
  };

  if (shutdown.isSuccess) {
    return (
      <TabView title={t("settings.system")}>
        <p role="status">{t("settings.shutdownStarted")}</p>
      </TabView>
    );
  }

  return (
    <TabView title={t("settings.system")}>
      <div>
        <div className="flex flex-wrap gap-4">
          <Button
            type="button"
            variant="destructive"
            onClick={() => setRebootModalOpened(true)}
            isLoading={rebootPending}
            disabled={!node_power || busy}
          >
            {t("settings.rebootButton")}
          </Button>
          <Button
            type="button"
            variant="destructive"
            onClick={() => setShutdownModalOpened(true)}
            isLoading={shutdown.isPending}
            disabled={!canShutdown}
          >
            {t("settings.shutdownButton")}
          </Button>
          <Button
            type="button"
            variant="bw"
            onClick={handleReloadBMC}
            isLoading={reloadPending}
            disabled={!admin || busy}
          >
            {t("settings.reloadDaemonButton")}
          </Button>
        </div>
      </div>

      <SystemTime editable={admin} />
      <Suspense fallback={<AboutSkeleton />}>
        <SystemAbout />
      </Suspense>
      <RebootModal
        isOpen={node_power && rebootModalOpened}
        onClose={() => setRebootModalOpened(false)}
        onReboot={handleRebootBMC}
        title={t("settings.rebootModalTitle")}
        message={t("settings.rebootModalDescription")}
      />
      <ConfirmationModal
        isOpen={canShutdown && shutdownModalOpened}
        onClose={() => setShutdownModalOpened(false)}
        onConfirm={handleShutdown}
        confirmLabel={t("settings.shutdownButton")}
        confirmVariant="destructive"
        title={t("settings.shutdownModalTitle")}
        message={t("settings.shutdownModalDescription")}
      />
    </TabView>
  );
}
