import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { type FanCurve } from "@/lib/api/get";
import { useFanCurveMutation } from "@/lib/api/set";

interface Props {
  currentCurve: FanCurve;
  canConfigure: boolean;
}

const field =
  "h-9 w-full rounded-md border border-neutral-300 bg-white px-2 text-sm dark:border-neutral-700 dark:bg-neutral-900";

export default function FanCurveControl({ currentCurve, canConfigure }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [points, setPoints] = useState<{ temperature: string; duty: string }[]>(
    []
  );
  const { mutate, reset, isPending, isError } = useFanCurveMutation();
  const curve = {
    enabled,
    points: points.map(({ temperature, duty }) => ({
      temperature_c: temperature === "" ? NaN : Number(temperature),
      pwm_percent: duty === "" ? NaN : Number(duty),
    })),
  };
  const valid =
    curve.points.length >= 2 &&
    curve.points.every((point, index) => {
      const previous = curve.points[index - 1];
      return (
        Number.isInteger(point.temperature_c) &&
        point.temperature_c >= 0 &&
        point.temperature_c <= 85 &&
        Number.isInteger(point.pwm_percent) &&
        point.pwm_percent >= 0 &&
        point.pwm_percent <= 100 &&
        (!previous ||
          (previous.temperature_c < point.temperature_c &&
            previous.pwm_percent <= point.pwm_percent))
      );
    });

  function changeOpen(next: boolean) {
    if (isPending) return;
    if (next) {
      reset();
      setEnabled(currentCurve.enabled);
      setPoints(
        currentCurve.points.map((point) => ({
          temperature: String(point.temperature_c),
          duty: String(point.pwm_percent),
        }))
      );
    }
    setOpen(next);
  }

  function changePoint(
    index: number,
    field: "temperature" | "duty",
    value: string
  ) {
    setPoints((current) =>
      current.map((point, i) =>
        i === index ? { ...point, [field]: value } : point
      )
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      {currentCurve.enabled && (
        <span className="text-sm">{t("info.fanAutomatic")}</span>
      )}
      {canConfigure && (
        <Dialog open={open} onOpenChange={changeOpen}>
          <DialogTrigger asChild>
            <Button type="button" variant="bw">
              {t("info.fanCurve")}
            </Button>
          </DialogTrigger>
          <DialogContent className="max-h-[90dvh] overflow-y-auto sm:rounded-2xl">
            <DialogHeader>
              <DialogTitle>{t("info.fanCurve")}</DialogTitle>
              <DialogDescription>
                {t("info.fanCurveDescription")}
              </DialogDescription>
            </DialogHeader>
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (valid && !isPending)
                  mutate(curve, { onSuccess: () => setOpen(false) });
              }}
            >
              <label className="flex items-center gap-2 text-sm font-medium">
                <input
                  type="checkbox"
                  checked={enabled}
                  disabled={isPending}
                  onChange={(event) => setEnabled(event.target.checked)}
                />
                {t("info.fanAutomatic")}
              </label>
              <div className="grid grid-cols-2 gap-2 text-sm font-medium">
                <span>{t("info.fanCurveTemperature")}</span>
                <span>{t("info.fanCurvePwm")}</span>
                {points.map((point, index) => (
                  <div
                    className="col-span-2 grid grid-cols-2 gap-2"
                    key={index}
                  >
                    <input
                      className={field}
                      type="number"
                      min={0}
                      max={85}
                      step={1}
                      required
                      aria-label={`${t("info.fanCurveTemperature")} ${index + 1}`}
                      value={point.temperature}
                      disabled={isPending}
                      onChange={(event) =>
                        changePoint(index, "temperature", event.target.value)
                      }
                    />
                    <input
                      className={field}
                      type="number"
                      min={0}
                      max={100}
                      step={1}
                      required
                      aria-label={`${t("info.fanCurvePwm")} ${index + 1}`}
                      value={point.duty}
                      disabled={isPending}
                      onChange={(event) =>
                        changePoint(index, "duty", event.target.value)
                      }
                    />
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="bw"
                  disabled={isPending || points.length >= 8}
                  onClick={() =>
                    setPoints((current) => [
                      ...current,
                      { temperature: "", duty: "" },
                    ])
                  }
                >
                  {t("info.fanCurveAdd")}
                </Button>
                <Button
                  type="button"
                  variant="bw"
                  disabled={isPending || points.length <= 2}
                  onClick={() => setPoints((current) => current.slice(0, -1))}
                >
                  {t("info.fanCurveRemove")}
                </Button>
              </div>
              {(!valid || isError) && (
                <p
                  role="alert"
                  className="text-sm text-red-600 dark:text-red-400"
                >
                  {t(isError ? "info.fanCurveError" : "info.fanCurveInvalid")}
                </p>
              )}
              <DialogFooter>
                <Button
                  type="submit"
                  disabled={!valid || isPending}
                  isLoading={isPending}
                >
                  {t("info.fanCurveSave")}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
