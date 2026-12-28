import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useRef } from "react";

import { useAxiosWithAuth } from "./_core";
import { type APIResponse } from "./types";

export interface USBTabResponse {
  bus_type: "Single bus" | "Usb hub";
  mode: "Host" | "Device" | "Flash";
  /** Node name as sent by bmcd, e.g. "node3". Parse with parseNodeNumber. */
  node: string;
  route: "Bmc" | "AlternativePort";
}

const powerKeys = ["node1", "node2", "node3", "node4"] as const;
export type PowerTabResponse = Partial<
  Record<(typeof powerKeys)[number], "0" | "1" | "Unknown">
>;

export interface AboutTabResponse {
  boot_mode?: "trial" | "production" | "safe" | "unknown";
  trial_id?: string | null;
  board_model: string;
  board_revision: string;
  hostname: string;
  api: string;
  /** BMC firmware version (from os-release VERSION). */
  version: string;
  /** bmcd daemon version (Cargo package version). */
  bmcd_version: string;
  /** Raw string from bmcd; converted to Date in useAboutTabData. */
  buildtime: string;
  buildroot: string;
  kernel?: string | null;
  uboot?: string | null;
}

export interface FlashStatus {
  Transferring?: {
    id: number;
    process_name: string;
    size: number;
    cancelled: boolean;
    bytes_written: number;
  };
  Done?: [{ secs: number; nanos: number }, number];
  Error?: string;
}

export interface InfoTabResponse {
  ip: { device: string; ip: string; mac: string }[];
  storage: { name: string; total_bytes: number; bytes_free: number }[];
}

export interface TemperatureResponse {
  cpu_millicelsius: number | null;
}

export interface ResourceSample {
  cpu_total_ticks: number | null;
  cpu_idle_ticks: number | null;
  ram_total_kib: number | null;
  ram_used_kib: number | null;
}

export function cpuUsage(last: ResourceSample | null, now: ResourceSample) {
  if (
    last?.cpu_total_ticks == null ||
    last.cpu_idle_ticks === null ||
    now.cpu_total_ticks === null ||
    now.cpu_idle_ticks === null
  )
    return null;
  const total = now.cpu_total_ticks - last.cpu_total_ticks;
  const idle = now.cpu_idle_ticks - last.cpu_idle_ticks;
  return total > 0 && idle >= 0 && idle <= total
    ? Math.round((100 * (total - idle)) / total)
    : null;
}

export function useBmcResources() {
  const api = useAxiosWithAuth();
  const last = useRef<ResourceSample | null>(null);
  return useQuery({
    queryKey: ["bmcResources"],
    refetchInterval: 3000,
    gcTime: 0,
    retry: false,
    networkMode: "always",
    queryFn: async ({ signal }) => {
      const { data } = await api.get<APIResponse<ResourceSample>>("/bmc", {
        params: { opt: "get", type: "resources" },
        timeout: 2500,
        signal,
      });
      const sample = data.response[0].result;
      const cpu = cpuUsage(last.current, sample);
      last.current = sample;
      return { ...sample, cpu };
    },
  });
}

export interface FanCurve {
  enabled: boolean;
  points: { temperature_c: number; pwm_percent: number }[];
}

interface CoolingDevice {
  device: string;
  max_speed: number;
  speed: number;
}

export interface NodeInfoResponse {
  module_name: string | null;
  name: string | null;
  power_on_time: number | null;
  uart_baud: string | null;
}

/** Unassigned slots are null so that the array index remains the physical slot. */
export type NodeSlots = (NodeInfoResponse | null)[];

export function useUSBTabData() {
  const api = useAxiosWithAuth();

  return useSuspenseQuery({
    queryKey: ["usbTabData"],
    queryFn: async () => {
      const response = await api.get<APIResponse<USBTabResponse[]>>("/bmc", {
        params: {
          opt: "get",
          type: "usb",
        },
      });
      return response.data.response[0].result[0];
    },
  });
}

export function usePowerTabData() {
  const api = useAxiosWithAuth();

  return useQuery({
    queryKey: ["powerTabData"],
    retry: false,
    gcTime: 0,
    refetchInterval: 3000,
    networkMode: "always",
    queryFn: async () => {
      const { data } = await api.get<APIResponse<[PowerTabResponse]>>("/bmc", {
        params: { opt: "get", type: "power" },
        timeout: 5000,
      });
      const states = data.response[0].result[0];
      return powerKeys.map((key) => {
        const state = states[key];
        return state === "1" ? true : state === "0" ? false : null;
      });
    },
  });
}

export function useAboutTabData(refreshBootMode = false) {
  const api = useAxiosWithAuth();

  return useSuspenseQuery({
    queryKey: ["aboutTabData"],
    staleTime: refreshBootMode ? 0 : 1000 * 60 * 60,
    refetchInterval: refreshBootMode ? 15000 : false,
    queryFn: async () => {
      const response = await api.get<APIResponse<AboutTabResponse>>("/bmc", {
        params: {
          opt: "get",
          type: "about",
        },
      });
      return {
        ...response.data.response[0].result,
        buildtime: new Date(response.data.response[0].result.buildtime),
      };
    },
  });
}

export function useInfoTabData() {
  const api = useAxiosWithAuth();

  return useSuspenseQuery({
    queryKey: ["infoTabData"],
    queryFn: async () => {
      const response = await api.get<APIResponse<InfoTabResponse>>("/bmc", {
        params: {
          opt: "get",
          type: "info",
        },
      });
      return response.data.response[0].result;
    },
  });
}

export function useNodesTabData(visible: readonly number[]) {
  const api = useAxiosWithAuth();

  return useSuspenseQuery({
    queryKey: ["nodesTabData", visible],
    gcTime: 0,
    queryFn: async () => {
      const response = await api.get<APIResponse<NodeSlots>>("/bmc", {
        params: {
          opt: "get",
          type: "node_info",
        },
      });
      return response.data.response[0].result;
    },
  });
}

export function useFlashStatusQuery(enabled: boolean) {
  const api = useAxiosWithAuth();

  return useQuery({
    queryKey: ["flashStatus"],
    staleTime: 1000, // Valid for 1 second
    queryFn: async () => {
      const response = await api.get<FlashStatus>("/bmc", {
        params: {
          opt: "get",
          type: "flash",
        },
      });
      return response.data;
    },
    refetchInterval: 1000, // Refetch every 1 second
    enabled, // Enable/disable the query based on the provided boolean value
  });
}

export function useFirmwareStatusQuery(enabled: boolean) {
  const api = useAxiosWithAuth();

  return useQuery({
    queryKey: ["firmwareStatus"],
    staleTime: 1000, // Valid for 1 second
    queryFn: async () => {
      const response = await api.get<FlashStatus>("/bmc", {
        params: {
          opt: "get",
          type: "firmware",
        },
      });
      return response.data;
    },
    refetchInterval: 1000, // Refetch every 1 second
    enabled, // Enable/disable the query based on the provided boolean value
  });
}

export function useBmcTemperature() {
  const api = useAxiosWithAuth();

  return useQuery({
    queryKey: ["bmcTemperature"],
    refetchInterval: 3000,
    networkMode: "always",
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const { data } = await api.get<APIResponse<TemperatureResponse>>("/bmc", {
        params: { opt: "get", type: "temperature" },
        timeout: 2500,
        signal,
      });
      return data.response[0].result.cpu_millicelsius;
    },
  });
}

export function useCoolingDevicesQuery() {
  const api = useAxiosWithAuth();

  return useSuspenseQuery({
    queryKey: ["coolingDevices"],
    queryFn: async () => {
      const response = await api.get<APIResponse<CoolingDevice[]>>("/bmc", {
        params: {
          opt: "get",
          type: "cooling",
        },
      });
      return response.data.response[0].result;
    },
  });
}

export function useFanCurveQuery() {
  const api = useAxiosWithAuth();
  return useQuery({
    queryKey: ["fanCurve"],
    retry: false,
    queryFn: async ({ signal }) => {
      const { data } = await api.get<FanCurve | null>("/bmc/fan", {
        signal,
        timeout: 2500,
      });
      return data;
    },
  });
}

export function useUSBNode1Query() {
  const api = useAxiosWithAuth();

  return useSuspenseQuery({
    queryKey: ["usbNode1"],
    queryFn: async () => {
      const response = await api.get<APIResponse<boolean>>("/bmc", {
        params: {
          opt: "get",
          type: "usb_node1",
        },
      });

      return response.data.response[0].result;
    },
  });
}
