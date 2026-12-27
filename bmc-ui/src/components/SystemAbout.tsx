import TimeAgo from "javascript-time-ago";
import de from "javascript-time-ago/locale/de";
import en from "javascript-time-ago/locale/en";
import es from "javascript-time-ago/locale/es";
import nl from "javascript-time-ago/locale/nl";
import pl from "javascript-time-ago/locale/pl";
import zh from "javascript-time-ago/locale/zh";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import ConfirmTrial from "@/components/ConfirmTrial";
import TableItem from "@/components/TableItem";
import { useAboutTabData } from "@/lib/api/get";

import { version } from "../../package.json";

TimeAgo.addDefaultLocale(en);
TimeAgo.addLocale(de);
TimeAgo.addLocale(es);
TimeAgo.addLocale(nl);
TimeAgo.addLocale(pl);
TimeAgo.addLocale(zh);

export default function SystemAbout() {
  const {
    t,
    i18n: { language },
  } = useTranslation();
  const { data, isError } = useAboutTabData(true);
  const revision = data.board_revision.trim().replace(/^v+/i, "");

  const timeAgo = useMemo(() => new TimeAgo(language), [language]);

  return (
    <section aria-labelledby="system-about">
      <h3 id="system-about" className="mb-5 text-lg font-bold">
        {t("navigation.about")}
      </h3>
      <dl className="flex flex-col">
        <TableItem term={t("about.bootMode")}>
          <div className="flex flex-wrap items-center justify-end gap-3 lg:justify-start">
            <span
              className={
                data.boot_mode === "trial"
                  ? "font-semibold text-amber-800 dark:text-amber-300"
                  : "font-semibold"
              }
            >
              {data.boot_mode === "trial"
                ? t("about.trial")
                : data.boot_mode === "production"
                  ? t("about.production")
                  : data.boot_mode === "safe"
                    ? t("about.safe")
                    : t("about.unknownBoot")}
            </span>
            {!isError && <ConfirmTrial data={data} />}
          </div>
        </TableItem>
        <TableItem term={t("about.boardModel")}>
          {data.board_model}
          {revision && ` (v${revision})`}
        </TableItem>
        <TableItem term={t("about.hostname")}>{data.hostname}</TableItem>
        <TableItem
          term={t("about.firmwareVersion")}
        >{`v${data.version.replace(/^v+/i, "")}`}</TableItem>
        <TableItem
          term={t("about.daemonVersion")}
        >{`v${data.bmcd_version.replace(/^v+/i, "")}`}</TableItem>
        <TableItem term={t("about.buildTime")}>
          {data.buildtime.toLocaleString()} (
          {timeAgo.format(new Date(data.buildtime))})
        </TableItem>
        <TableItem term={t("about.buildrootRelease")}>
          {data.buildroot}
        </TableItem>
        <TableItem term={t("about.kernel")}>
          {data.kernel ?? t("info.temperatureUnavailable")}
        </TableItem>
        <TableItem term={t("about.uboot")}>
          {data.uboot ?? t("info.temperatureUnavailable")}
        </TableItem>
        <TableItem term={t("about.apiVersion")}>{`v${data.api}`}</TableItem>
        <TableItem term={t("about.bmcUI")}>{`v${version}`}</TableItem>
      </dl>
    </section>
  );
}
