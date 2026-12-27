import { hashKey, useQueryClient } from "@tanstack/react-query";
import { createLazyFileRoute } from "@tanstack/react-router";
import {
  Check,
  EthernetPort,
  Network,
  RefreshCw,
  ShieldCheck,
  Timer,
  Undo2,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { SwitchMetrics } from "@/components/SwitchMetrics";
import { SwitchQos } from "@/components/SwitchQos";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  type LinkSpeed,
  type Profile,
  switchDisconnected,
  type SwitchStatus,
  useSwitchAPI,
} from "@/lib/api/hardware";
import { canConfigurePort, nodeIndices, usePermissions } from "@/lib/api/users";
import { editRows, flatProfile, readRow, type Row } from "@/lib/switch";
import { cn } from "@/lib/utils";

export const Route = createLazyFileRoute("/_tabLayout/switch")({
  component: SwitchTab,
});
interface Draft {
  base: Profile;
  enabled: boolean;
  rows: Row[];
  speeds: LinkSpeed[];
  bond?: Profile["bond"];
}
function draftOf(p: Profile): Draft {
  return {
    base: p,
    enabled: p.enabled,
    rows: editRows(p),
    speeds: p.speeds ?? p.ports.map(() => null),
    bond: p.bond,
  };
}
function sameProfile(a: Profile | null, b: Profile | null) {
  return !!a && !!b && hashKey([a]) === hashKey([b]);
}
const field =
  "h-9 w-full min-w-0 rounded-md border border-neutral-300 bg-white px-2.5 text-sm focus:border-lime-500 focus:outline-1 focus:outline-lime-500 disabled:bg-neutral-100 disabled:text-neutral-500 dark:border-neutral-700 dark:bg-neutral-900 dark:disabled:bg-neutral-800";
function SwitchTab() {
  const { t } = useTranslation();
  const permissions = usePermissions();
  const canEdit = nodeIndices.some((i) => canConfigurePort(permissions, i));
  const client = useQueryClient();
  const views = ["traffic", "errors", "macs", "vlans", "qos"] as const;
  const [selected, select] = useState<(typeof views)[number]>("traffic");
  const { status, trial, decide } = useSwitchAPI();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [sending, send] = useState(false);
  const [error, setError] = useState(false);
  const data = status.data;
  async function reload() {
    setError(false);
    await Promise.all([
      status.refetch(),
      client.invalidateQueries({ queryKey: ["portMetrics"] }),
      client.invalidateQueries({ queryKey: ["switchMacs"] }),
    ]);
  }
  async function submit(
    request: () => Promise<unknown>,
    applied: (state: SwitchStatus) => boolean
  ) {
    if (!canEdit) return;
    send(true);
    setError(false);
    try {
      await request();
      setDraft(null);
      await status.refetch();
    } catch (reason) {
      const disconnected = switchDisconnected(reason);
      if (!disconnected) setError(true);
      const fresh = await status.refetch();
      if (disconnected && fresh.isSuccess) {
        if (applied(fresh.data)) setDraft(null);
        else setError(true);
      }
    } finally {
      send(false);
    }
  }
  if (!data)
    return (
      <div role="status" className="flex items-center justify-between">
        {t(status.isError ? "hardware.error" : "hardware.load")}
        <Button variant="bwSquare" onClick={() => void reload()}>
          {t("hardware.refresh")}
        </Button>
      </div>
    );
  const profile = data.candidate ?? data.current ?? flatProfile();
  const form =
    data.busy || !canEdit ? draftOf(profile) : (draft ?? draftOf(profile));
  const stale =
    !!draft && !!data.current && !sameProfile(data.current, draft.base);
  const reconnecting = status.isFetching && status.failureCount > 0;
  const locked =
    !canEdit ||
    reconnecting ||
    sending ||
    data.busy ||
    !data.editable ||
    stale ||
    status.isError;
  const validPorts = form.rows.map(readRow);
  const invalid = form.enabled && validPorts.includes(null);
  const next: Profile = {
    ...(form.enabled
      ? { enabled: true, ports: validPorts.filter((p) => p !== null) }
      : flatProfile()),
    ...(form.bond ? { bond: form.bond } : {}),
    ...(form.speeds.some((s) => s !== null) ? { speeds: form.speeds } : {}),
  };
  const dirty = !!draft && !sameProfile(next, form.base);
  const bond = form.bond ?? "independent";
  const speedMismatch =
    (bond === "802.3ad" || bond === "balance-xor") &&
    form.speeds[4] !== form.speeds[5];
  const bondInvalid =
    !!form.bond &&
    form.enabled &&
    JSON.stringify(validPorts[4]) !== JSON.stringify(validPorts[5]);
  const ge1Vlan = validPorts[5]?.native ?? 1;
  const split = form.enabled && !form.bond && ge1Vlan !== 1;
  const splitConflict =
    split && (validPorts[4]?.tags.includes(ge1Vlan) ?? false);
  const wasSplit = form.base.enabled && form.base.ports[5].native !== 1;
  function edit(i: number, values: Partial<Row>) {
    setDraft({
      ...form,
      rows: form.rows.map((r, j) => (i === j ? { ...r, ...values } : r)),
    });
  }
  function presetSplit() {
    setDraft({
      ...form,
      enabled: true,
      rows: [1, 1, 30, 30, 1, 30].map((vid) => ({
        native: String(vid),
        trunk: false,
        tags: "",
      })),
    });
  }
  const pending = data.busy && data.seconds > 1 && !reconnecting;
  const canDecide =
    permissions.network ||
    (!!data.current &&
      !!data.candidate &&
      data.current.enabled === data.candidate.enabled &&
      data.current.bond === data.candidate.bond &&
      data.current.ports.every(
        (port, i) =>
          canConfigurePort(permissions, i) ||
          (hashKey([port]) === hashKey([data.candidate?.ports[i]]) &&
            (data.current?.speeds?.[i] ?? null) ===
              (data.candidate?.speeds?.[i] ?? null))
      ));
  const view = data.busy && canDecide ? "vlans" : selected;
  const decision = (keep: boolean) =>
    submit(
      () => decide(data.id, keep),
      (state) =>
        !state.busy &&
        sameProfile(state.current, keep ? data.candidate : data.current)
    );
  return (
    <section className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-xl font-semibold">
          <Network size={22} />
          {t("hardware.ports")}
        </h2>
        <div className="flex items-center gap-3 text-sm">
          <span className="flex items-center gap-2 text-neutral-500">
            <span
              className={cn(
                "size-2 rounded-full",
                dirty || data.busy || reconnecting || status.isError
                  ? "bg-amber-500"
                  : "bg-green-600"
              )}
            />
            {reconnecting && !data.busy
              ? t("hardware.busy")
              : dirty
                ? t("hardware.unsaved")
                : t("hardware.live")}
          </span>
          <button
            aria-label={t("hardware.refresh")}
            title={t("hardware.refresh")}
            className="rounded border border-neutral-300 p-2 dark:border-neutral-600"
            onClick={() => void reload()}
          >
            <RefreshCw
              size={15}
              className={cn(status.isFetching && "animate-spin")}
            />
          </button>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-1 rounded-lg bg-neutral-100 p-1 text-sm sm:flex sm:flex-wrap dark:bg-neutral-800">
        {views.map((v) => (
          <button
            type="button"
            key={v}
            disabled={sending || (data.busy && canDecide)}
            aria-pressed={v === view}
            className={cn(
              "flex-1 rounded-md px-2 py-2 font-semibold whitespace-nowrap",
              v === "qos" && "col-span-2",
              v === view
                ? "bg-neutral-900 text-white dark:bg-turing-btn dark:text-black"
                : "hover:bg-white dark:hover:bg-neutral-700"
            )}
            onClick={() => select(v)}
          >
            {v === "vlans" && data.linkSpeeds
              ? t("hardware.portSettings")
              : t(`metrics.${v}` as const)}
            {v === "vlans" && !data.linkSpeeds && data.bonding && " / GE"}
          </button>
        ))}
      </div>
      {(error || status.isError || stale || data.failed) && (
        <p
          role="alert"
          className="rounded-lg bg-red-50 p-4 text-sm text-red-800 dark:bg-red-950 dark:text-red-200"
        >
          {t(
            stale
              ? "hardware.stale"
              : data.failed
                ? "hardware.failed"
                : "hardware.error"
          )}
        </p>
      )}
      {view === "qos" ? (
        <SwitchQos permissions={permissions} />
      ) : view !== "vlans" ? (
        <SwitchMetrics view={view} links={data.links} />
      ) : (
        <>
          {data.busy && (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100">
              <Timer size={19} />
              <span className="flex-1 basis-64" role="status">
                {pending
                  ? t("hardware.active", { seconds: data.seconds })
                  : t("hardware.busy")}
              </span>
              {pending && canDecide && (
                <>
                  <Button
                    variant="bwSquare"
                    disabled={sending}
                    onClick={() => void decision(false)}
                  >
                    <Undo2 size={16} />
                    {t("hardware.revert")}
                  </Button>
                  <Button
                    disabled={sending || status.isError}
                    onClick={() => void decision(true)}
                  >
                    <Check size={16} />
                    {t("hardware.save")}
                  </Button>
                </>
              )}
            </div>
          )}
          {!data.busy && !data.editable && (
            <p
              role="alert"
              className="text-sm text-amber-700 dark:text-amber-300"
            >
              {t("hardware.managed")}
            </p>
          )}
          <div className="overflow-hidden rounded-xl border border-neutral-200 dark:border-neutral-700">
            <div className="flex items-center justify-between gap-4 border-b border-neutral-200 bg-neutral-50 px-4 py-4 dark:border-neutral-700 dark:bg-neutral-800/60">
              <div className="flex items-center gap-3">
                <Switch
                  id="filter"
                  disabled={locked || !permissions.network}
                  checked={form.enabled}
                  onCheckedChange={(enabled) => setDraft({ ...form, enabled })}
                />
                <label className="text-sm font-semibold" htmlFor="filter">
                  {t("hardware.filter")}
                </label>
              </div>
              <span className="font-mono text-xs text-neutral-500">
                br0 · RTL8370MB
              </span>
            </div>
            {data.bonding && (
              <div className="border-b border-neutral-200 px-4 py-4 dark:border-neutral-700">
                <label className="block max-w-sm text-sm font-semibold">
                  {t("hardware.bondMode")}
                  <select
                    className={cn(field, "mt-1")}
                    aria-label={t("hardware.bondMode")}
                    aria-describedby="ge-uplink-warning"
                    disabled={locked || !permissions.network}
                    value={bond}
                    onChange={(e) => {
                      const value = e.target.value as
                        Profile["bond"] | "independent";
                      setDraft({
                        ...form,
                        bond: value === "independent" ? undefined : value,
                      });
                    }}
                  >
                    <option value="independent">
                      {t("hardware.independent")}
                    </option>
                    <option value="802.3ad">802.3ad (LACP)</option>
                    {data.staticLag && (
                      <option value="balance-xor">
                        {t("hardware.staticLag")} (balance-xor)
                      </option>
                    )}
                    <option value="active-backup">
                      {t("hardware.activeBackup")}
                    </option>
                  </select>
                </label>
                <p
                  id="ge-uplink-warning"
                  className="mt-2 text-sm text-amber-700 dark:text-amber-300"
                >
                  {t(`hardware.bondWarnings.${bond}`)}
                </p>
                {(bondInvalid || speedMismatch) && (
                  <p
                    role="alert"
                    className="mt-2 text-sm text-red-700 dark:text-red-300"
                  >
                    {t(
                      speedMismatch
                        ? "hardware.speedMismatch"
                        : "hardware.bondMismatch"
                    )}
                  </p>
                )}
              </div>
            )}
            {data.splitUplinks && !form.bond && permissions.network && (
              <div className="border-b border-neutral-200 px-4 py-4 dark:border-neutral-700">
                <Button
                  variant="bwSquare"
                  disabled={locked}
                  onClick={presetSplit}
                >
                  {t("hardware.splitPreset")}
                </Button>
                <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">
                  {t("hardware.splitPresetHelp")}
                </p>
              </div>
            )}
            <div className="hidden grid-cols-[1.05fr_1.35fr_1fr_1fr_1.6fr] gap-4 border-b border-neutral-200 px-4 py-3 text-xs font-semibold text-neutral-500 md:grid dark:border-neutral-700 dark:text-neutral-400">
              <span>{t("hardware.port")}</span>
              <span>
                {t(data.linkSpeeds ? "hardware.linkSpeed" : "hardware.link")}
              </span>
              <span>{t("hardware.mode")}</span>
              <span>{t("hardware.native")}</span>
              <span>{t("hardware.tags")}</span>
            </div>
            {data.links.map((port: SwitchStatus["links"][number], i) => {
              const row = form.rows[i];
              const name = i < 4 ? "Node " + (i + 1) : port.name.toUpperCase();
              const portLocked = locked || !canConfigurePort(permissions, i);
              const disabled = portLocked || !form.enabled;
              const broken = !validPorts[i] && form.enabled;
              const live = (
                <span className="flex items-center gap-2 text-sm">
                  <span
                    className={cn(
                      "size-2 shrink-0 rounded-full",
                      port.link
                        ? "bg-green-600 dark:bg-lime-400"
                        : "bg-neutral-300 dark:bg-neutral-600"
                    )}
                  />
                  {port.link
                    ? port.speed
                      ? port.speed + " Mbit/s"
                      : t("hardware.on")
                    : t("hardware.off")}
                </span>
              );
              return (
                <div
                  key={port.name}
                  className={cn(
                    "grid grid-cols-2 items-center gap-3 border-neutral-200 px-4 py-3 md:grid-cols-[1.05fr_1.35fr_1fr_1fr_1.6fr] md:gap-4 dark:border-neutral-700",
                    i > 0 && "border-t",
                    i === 4 && "border-t-2",
                    broken && "bg-red-50 dark:bg-red-950/30"
                  )}
                >
                  <div className="flex flex-col gap-1">
                    <span className="flex items-center gap-2 font-semibold">
                      <EthernetPort
                        size={19}
                        className={
                          port.link
                            ? "text-green-700 dark:text-lime-400"
                            : "text-neutral-400"
                        }
                      />
                      {name}
                    </span>
                    {data.linkSpeeds && live}
                  </div>
                  {data.linkSpeeds ? (
                    data.current === null ? (
                      <span>—</span>
                    ) : (
                      <label className="min-w-0">
                        <span className="text-xs md:hidden">
                          {t("hardware.linkSpeed")}
                        </span>
                        <select
                          className={field}
                          aria-label={name + " " + t("hardware.linkSpeed")}
                          disabled={portLocked}
                          value={form.speeds[i] ?? "auto"}
                          onChange={(e) => {
                            const speed =
                              e.target.value === "auto"
                                ? null
                                : (Number(e.target.value) as LinkSpeed);
                            setDraft({
                              ...form,
                              speeds: form.speeds.map((s, j) =>
                                i === j ? speed : s
                              ),
                            });
                          }}
                        >
                          <option value="auto">
                            {t("hardware.autoSpeed")}
                          </option>
                          {[1000, 100, 10].map((speed) => (
                            <option key={speed} value={speed}>
                              {speed} Mbit/s
                            </option>
                          ))}
                        </select>
                      </label>
                    )
                  ) : (
                    live
                  )}
                  {data.current === null ? (
                    <span className="col-span-2 text-neutral-500 md:col-span-3">
                      —
                    </span>
                  ) : (
                    <>
                      <label className="min-w-0">
                        <span className="text-xs md:hidden">
                          {t("hardware.mode")}
                        </span>
                        <select
                          className={field}
                          aria-label={name + " " + t("hardware.mode")}
                          disabled={disabled}
                          value={row.trunk ? "trunk" : "access"}
                          onChange={(e) => {
                            const trunk = e.target.value === "trunk";
                            edit(
                              i,
                              i === 5 && trunk
                                ? { trunk, native: "1" }
                                : { trunk }
                            );
                          }}
                        >
                          <option value="access">Access</option>
                          <option value="trunk">Trunk</option>
                        </select>
                      </label>
                      <label className="min-w-0">
                        <span className="text-xs md:hidden">
                          {t("hardware.native")}
                        </span>
                        <input
                          aria-label={name + " " + t("hardware.native")}
                          className={field}
                          disabled={
                            disabled ||
                            i === 4 ||
                            (i === 5 &&
                              (!data.splitUplinks || !!form.bond || row.trunk))
                          }
                          inputMode="numeric"
                          maxLength={4}
                          value={row.native}
                          onChange={(e) => edit(i, { native: e.target.value })}
                        />
                      </label>
                      <label className="col-span-2 min-w-0 md:col-span-1">
                        <span className="text-xs md:hidden">
                          {t("hardware.tags")}
                        </span>
                        <input
                          aria-label={name + " " + t("hardware.tags")}
                          className={field}
                          disabled={disabled || !row.trunk}
                          placeholder={row.trunk ? "10, 20, 30" : "—"}
                          value={row.trunk ? row.tags : ""}
                          onChange={(e) => edit(i, { tags: e.target.value })}
                        />
                      </label>
                    </>
                  )}
                </div>
              );
            })}
          </div>
          {invalid && (
            <p role="alert" className="text-sm text-red-700 dark:text-red-300">
              {t("hardware.invalid")}
            </p>
          )}
          {splitConflict && (
            <p role="alert" className="text-sm text-red-700 dark:text-red-300">
              {t("hardware.splitConflict")}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-1 basis-80 gap-2 text-sm leading-6 text-neutral-600 dark:text-neutral-400">
              <ShieldCheck size={18} className="mt-1 shrink-0" />
              <div>
                <p>
                  {t(
                    split
                      ? "hardware.splitNote"
                      : wasSplit
                        ? "hardware.splitExit"
                        : form.enabled || data.current?.enabled
                          ? "hardware.note"
                          : "hardware.flat"
                  )}
                </p>
                {(data.linkSpeeds === true || data.bonding === true) && (
                  <p>{t("hardware.trialNote")}</p>
                )}
              </div>
            </div>
            {!data.busy && (
              <div className="flex flex-wrap gap-2">
                {draft && (
                  <Button
                    variant="bwSquare"
                    onClick={() => setDraft(null)}
                    disabled={sending}
                  >
                    {t("hardware.undo")}
                  </Button>
                )}
                <Button
                  disabled={
                    locked ||
                    invalid ||
                    bondInvalid ||
                    splitConflict ||
                    speedMismatch ||
                    !dirty
                  }
                  onClick={() =>
                    void submit(
                      () => trial(form.base, next),
                      (state) =>
                        state.busy && sameProfile(state.candidate, next)
                    )
                  }
                >
                  {t("hardware.test")}
                </Button>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
