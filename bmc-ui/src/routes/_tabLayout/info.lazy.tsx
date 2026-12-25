import { createLazyFileRoute } from "@tanstack/react-router";
import { filesize } from "filesize";
import { Thermometer } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import FanCurveControl from "@/components/FanCurveControl";
import InfoSkeleton from "@/components/skeletons/info";
import TableItem from "@/components/TableItem";
import TabView from "@/components/TabView";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Slider } from "@/components/ui/slider";
import { useToast } from "@/hooks/use-toast";
import { useBackupMutation } from "@/lib/api/file";
import {
  useBmcTemperature,
  useCoolingDevicesQuery,
  useFanCurveQuery,
  useInfoTabData,
} from "@/lib/api/get";
import {
  useCoolingDeviceMutation,
  useNetworkResetMutation,
} from "@/lib/api/set";
import { usePermissions } from "@/lib/api/users";

/**
 * Calculates the progress data based on the total bytes and free bytes.
 *
 * @param totalBytes - The total number of bytes.
 * @param freeBytes - The number of free bytes.
 * @returns An object containing the human-readable used bytes, total bytes, and used percentage.
 */
const progressData = (totalBytes: number, freeBytes: number) => {
  const usedBytes = totalBytes - freeBytes;
  const usedPct = (usedBytes / totalBytes) * 100;

  return {
    usedHuman: filesize(usedBytes, { standard: "jedec" }),
    totalHuman: filesize(totalBytes, { standard: "jedec" }),
    usedPct: Math.round(usedPct),
  };
};

export const Route = createLazyFileRoute("/_tabLayout/info")({
  component: Info,
  errorComponent: () => <div>Error loading Info</div>,
  pendingComponent: InfoSkeleton,
});

function BmcTemperature() {
  const { t, i18n } = useTranslation();
  const { data, isError, isPending } = useBmcTemperature();
  const value =
    !isError && typeof data === "number" && Number.isFinite(data) ? data : null;
  // Match the passive and critical trips of the T113-S3 cpu-thermal zone.
  const critical = value !== null && value >= 100000;
  const high = value !== null && value >= 85000;
  const color = critical
    ? "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200"
    : high
      ? "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200"
      : "bg-neutral-100 text-neutral-800 dark:bg-neutral-800 dark:text-neutral-100";

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="font-medium">{t("info.bmcTemperature")}</span>
      <span
        className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-semibold tabular-nums ${color}`}
      >
        <Thermometer className="size-4" aria-hidden="true" />
        {isPending
          ? "…"
          : value === null
            ? t("info.temperatureUnavailable")
            : `${(value / 1000).toLocaleString(i18n.language, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} °C`}
        {high && (
          <span>
            ·{" "}
            {critical
              ? t("info.temperatureCritical")
              : t("info.temperatureHigh")}
          </span>
        )}
      </span>
    </div>
  );
}

function Info() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const permissions = usePermissions();
  const { data } = useInfoTabData();
  const { data: coolingDevices } = useCoolingDevicesQuery();
  const { data: fanCurve } = useFanCurveQuery();
  const manualCoolingDevices = coolingDevices.filter(
    (device) => device.device !== "system fan" || !fanCurve?.enabled
  );
  const [coolingDeviceSpeeds, setCoolingDeviceSpeeds] = useState<
    Partial<Record<string, number>>
  >({});
  const { mutate: mutateResetNetwork, isPending: resetNetworkPending } =
    useNetworkResetMutation();
  const { mutate: mutateCoolingDevices } = useCoolingDeviceMutation();
  const { mutate: mutateBackup, isPending: backupPending } =
    useBackupMutation();

  const handleBackupSubmit = () => {
    mutateBackup(undefined, {
      onSuccess: (data) => {
        const { blob, filename } = data;
        const url = window.URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.setAttribute("download", filename);
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.URL.revokeObjectURL(url);
        toast({
          title: t("info.backupButton"),
          description: (
            <>
              <p>{t("info.backupSuccess")}</p>
              <p className="mt-4 text-xs italic">{filename}</p>
            </>
          ),
        });
      },
      onError: (e) => {
        toast({
          title: t("info.backupFailed"),
          description: e.message,
          variant: "destructive",
        });
      },
    });
  };

  const handleResetNetwork = () => {
    mutateResetNetwork(undefined, {
      onSuccess: () => {
        toast({
          title: t("info.resetNetworkButton"),
          description: t("info.resetNetworkSuccess"),
        });
      },
      onError: (e) => {
        toast({
          title: t("info.resetNetworkButton"),
          description: e.message,
          variant: "destructive",
        });
      },
    });
  };

  return (
    <TabView>
      <div>
        <div className="mb-6 text-lg font-bold">{t("info.userStorage")}</div>
        <div className="space-y-4">
          {data.storage.map((storage) => {
            const { usedPct, usedHuman, totalHuman } = progressData(
              storage.total_bytes,
              storage.bytes_free
            );
            return (
              <div
                key={storage.name}
                className="flex items-center justify-between"
              >
                <div className="w-1/4 font-semibold">{storage.name}</div>
                <div className="relative w-1/2 lg:w-3/4">
                  <Progress
                    aria-label={t("info.ariaStorageUtilization")}
                    value={usedPct}
                    label={`${usedHuman} / ${totalHuman}`}
                    warningOnHigh
                  />
                </div>
              </div>
            );
          })}
        </div>
        <div className="mt-4">
          <Button
            type="button"
            onClick={() => handleBackupSubmit()}
            isLoading={backupPending}
            disabled={!permissions.admin || backupPending}
          >
            {t("info.backupButton")}
          </Button>
        </div>
      </div>

      <div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          {(coolingDevices.length > 0 || fanCurve) && (
            <div className="text-lg font-bold">{t("info.fanControl")}</div>
          )}
          <BmcTemperature />
          {fanCurve && (fanCurve.enabled || permissions.admin) && (
            <FanCurveControl
              currentCurve={fanCurve}
              canConfigure={permissions.admin}
            />
          )}
        </div>
        {manualCoolingDevices.length > 0 && (
          <div className="mt-6 space-y-4">
            {manualCoolingDevices.map((coolingDevice) => {
              const speed =
                coolingDeviceSpeeds[coolingDevice.device] ??
                coolingDevice.speed;
              return (
                <div
                  key={coolingDevice.device}
                  className="flex items-center justify-between"
                >
                  <div className="w-1/4 font-semibold">
                    {coolingDevice.device}
                  </div>
                  <div className="flex w-2/4 items-center lg:w-3/4">
                    <Slider
                      className="mr-4 md:mr-0"
                      value={[speed]}
                      min={0}
                      max={coolingDevice.max_speed}
                      onValueChange={(value) =>
                        setCoolingDeviceSpeeds((prevSpeeds) => ({
                          ...prevSpeeds,
                          [coolingDevice.device]: value[0],
                        }))
                      }
                      onValueCommit={(value) =>
                        mutateCoolingDevices(
                          { device: coolingDevice.device, speed: value[0] },
                          {
                            onSettled: () =>
                              setCoolingDeviceSpeeds((previous) => ({
                                ...previous,
                                [coolingDevice.device]: undefined,
                              })),
                          }
                        )
                      }
                    />
                    <div className="flex w-1/5 justify-end font-semibold lg:w-1/12">
                      {Math.round((speed / coolingDevice.max_speed) * 100)}%
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div>
        <div className="mb-6 text-lg font-bold">
          {t("info.networkInterfaces")}
        </div>
        <div className="space-y-4">
          {data.ip.map((ip) => (
            <dl key={ip.device}>
              <TableItem term={ip.device} />
              <TableItem term="ip">{ip.ip}</TableItem>
              <TableItem term="mac">{ip.mac}</TableItem>
            </dl>
          ))}
        </div>
        <div className="mt-4">
          <Button
            type="button"
            onClick={() => handleResetNetwork()}
            isLoading={resetNetworkPending}
            disabled={!permissions.network || resetNetworkPending}
          >
            {t("info.resetNetworkButton")}
          </Button>
        </div>
      </div>
    </TabView>
  );
}
