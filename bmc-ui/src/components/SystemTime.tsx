import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { errorText } from "@/lib/api/error-text";
import { useBmcTime, useSaveNtpServer } from "@/lib/api/time";

export default function SystemTime({ editable }: { editable: boolean }) {
  const { t, i18n } = useTranslation();
  const { toast } = useToast();
  const { data, isError } = useBmcTime();
  const { mutate, isPending } = useSaveNtpServer();
  const [now, setNow] = useState(() => performance.now());
  const [draft, setDraft] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(performance.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  const clock =
    data && !isError
      ? new Date(data.unix_time_ms + Math.max(0, now - data.receivedAt))
      : null;
  const server = data?.ntp_server ?? "";
  const value = draft ?? server;

  return (
    <section aria-labelledby="bmc-time" className="space-y-3">
      <h3 id="bmc-time" className="text-lg font-bold">
        {t("settings.bmcTime")}
      </h3>
      {clock ? (
        <time dateTime={clock.toISOString()} className="block tabular-nums">
          {clock.toLocaleString(i18n.language, { timeZone: "UTC" })} UTC
        </time>
      ) : (
        <p>{isError ? t("settings.timeUnavailable") : "…"}</p>
      )}
      {data &&
        !isError &&
        (editable ? (
          <form
            className="flex max-w-lg flex-wrap items-end gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (value.trim() === server || isPending) return;
              mutate(value.trim(), {
                onSuccess: () => {
                  setDraft(null);
                  toast({ title: t("settings.ntpSaved") });
                },
                onError: (e) => {
                  toast({
                    title: t("settings.ntpSaveFailed"),
                    description: errorText(e),
                    variant: "destructive",
                  });
                },
              });
            }}
          >
            <label className="grid min-w-52 flex-1 gap-1 text-sm font-semibold">
              {t("settings.ntpServer")}
              <input
                className="h-10 w-full rounded-md border border-neutral-200 px-3 dark:border-neutral-700 dark:bg-neutral-900"
                type="text"
                name="ntp-server"
                aria-describedby="ntp-server-help"
                value={value}
                maxLength={254}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                readOnly={isPending}
                onChange={(event) => setDraft(event.target.value)}
              />
            </label>
            <Button
              type="submit"
              isLoading={isPending}
              disabled={value.trim() === server || isPending}
            >
              {t("settings.ntpSave")}
            </Button>
            <p id="ntp-server-help" className="basis-full text-sm opacity-70">
              {t("settings.ntpHelp")}
            </p>
          </form>
        ) : (
          <p className="text-sm">
            {t("settings.ntpServer")} · {server || "pool.ntp.org"}
          </p>
        ))}
    </section>
  );
}
