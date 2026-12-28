import { useMutation, useQueryClient } from "@tanstack/react-query";

import { useAxiosWithAuth } from "./_core";
import { type FanCurve } from "./get";
import { type APIResponse } from "./types";

interface LoginResponse {
  id: string;
  description: string;
  name: string;
  username: string;
}

export function useConfirmTrialMutation() {
  const api = useAxiosWithAuth();
  const client = useQueryClient();
  return useMutation({
    mutationKey: ["confirmTrial"],
    retry: false,
    networkMode: "always",
    mutationFn: async (trial_id: string) => {
      const { data } = await api.post<{ boot_mode: string }>(
        "/bmc/firmware/confirm",
        { trial_id },
        { timeout: 15000 }
      );
      if (data.boot_mode !== "production")
        throw new Error("Unverified boot mode");
    },
    onSettled: () => client.invalidateQueries({ queryKey: ["aboutTabData"] }),
  });
}

export function useLoginMutation() {
  const api = useAxiosWithAuth();
  const client = useQueryClient();

  return useMutation({
    mutationKey: ["loginMutation"],
    onSuccess: () => client.removeQueries(),
    mutationFn: async (variables: { username: string; password: string }) => {
      const response = await api.post<LoginResponse>(
        `/bmc/authenticate`,
        variables
      );
      return response.data;
    },
  });
}

export function usePowerNodeMutation() {
  const api = useAxiosWithAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ["nodePowerMutation"],
    mutationFn: async (variables: { nodeId: number; powerOn: boolean }) => {
      const response = await api.get<APIResponse<string>>("/bmc", {
        params: {
          opt: "set",
          type: "power",
          [`node${variables.nodeId}`]: variables.powerOn ? "1" : "0",
        },
      });
      return response.data.response[0].result;
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["nodesTabData"] });
      return queryClient.invalidateQueries({ queryKey: ["powerTabData"] });
    },
  });
}

export interface NodePayload {
  name?: string;
  module_name?: string;
}

type NodeInfoPayload = Partial<Record<`Node${1 | 2 | 3 | 4}`, NodePayload>>;

export function useSetNodeInfoMutation() {
  const api = useAxiosWithAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ["setNodeInfoMutation"],
    mutationFn: async (nodeInfo: NodeInfoPayload) => {
      await api.post<void>("/bmc", nodeInfo, {
        params: {
          opt: "set",
          type: "node_info",
        },
      });
    },
    onSettled: () => {
      // Invalidate the query for the power tab data
      void queryClient.invalidateQueries({ queryKey: ["nodesTabData"] });
    },
  });
}

export function useResetNodeMutation() {
  const api = useAxiosWithAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ["setResetNodeMutation"],
    mutationFn: async (nodeId: number) => {
      const response = await api.get<APIResponse<string>>("/bmc", {
        params: {
          opt: "set",
          type: "reset",
          node: nodeId,
        },
      });
      return response.data.response[0].result;
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ["powerTabData"] }),
  });
}

export function useNetworkResetMutation() {
  const api = useAxiosWithAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ["networkResetMutation"],
    mutationFn: async () => {
      const response = await api.get<APIResponse<string>>("/bmc", {
        params: {
          opt: "set",
          type: "network",
          cmd: "reset",
        },
      });
      return response.data.response[0].result;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["infoTabData"] });
    },
  });
}

export function useRebootBMCMutation() {
  const api = useAxiosWithAuth();

  return useMutation({
    mutationKey: ["rebootBMCMutation"],
    mutationFn: async () => {
      const response = await api.get<APIResponse<string>>("/bmc", {
        params: {
          opt: "set",
          type: "reboot",
        },
      });
      return response.data.response[0].result;
    },
  });
}

export function useShutdownBMCMutation() {
  const api = useAxiosWithAuth();

  return useMutation({
    mutationKey: ["shutdownBMCMutation"],
    retry: false,
    networkMode: "always",
    mutationFn: async () => {
      await api.post<void>("/bmc/shutdown", undefined, {
        timeout: 15000,
        validateStatus: (status) => status === 202,
      });
    },
  });
}

export function useReloadBMCMutation() {
  const api = useAxiosWithAuth();

  return useMutation({
    mutationKey: ["reloadBMCMutation"],
    mutationFn: async () => {
      const response = await api.get<APIResponse<string>>("/bmc", {
        params: {
          opt: "set",
          type: "reload",
        },
      });
      return response.data.response[0].result;
    },
  });
}

export function useUSBModeMutation() {
  const api = useAxiosWithAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ["usbModeMutation"],
    mutationFn: async (variables: { node: number; mode: number }) => {
      const response = await api.get<APIResponse<string>>("/bmc", {
        params: {
          opt: "set",
          type: "usb",
          mode: variables.mode,
          node: variables.node,
        },
      });
      return response.data.response[0].result;
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["usbTabData"] });
    },
  });
}

export function useCoolingDeviceMutation() {
  const api = useAxiosWithAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ["coolingDeviceMutation"],
    mutationFn: async (variables: { device: string; speed: number }) => {
      const response = await api.get<APIResponse<string>>("/bmc", {
        params: {
          opt: "set",
          type: "cooling",
          device: variables.device,
          speed: variables.speed,
        },
      });
      return response.data.response[0].result;
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ["coolingDevices"] }),
  });
}

export function useFanCurveMutation() {
  const api = useAxiosWithAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (curve: FanCurve) => {
      await api.put("/bmc/fan", curve, { timeout: 5000 });
    },
    onSuccess: async (_data, curve) => {
      await queryClient.cancelQueries({ queryKey: ["fanCurve"] });
      queryClient.setQueryData(["fanCurve"], curve);
      await queryClient.invalidateQueries({ queryKey: ["coolingDevices"] });
    },
  });
}

export function useUSBNode1Mutation() {
  const api = useAxiosWithAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ["usbNode1Mutation"],
    mutationFn: async (variables: { alternative_port: boolean }) => {
      const response = await api.get<APIResponse<string>>("/bmc", {
        params: {
          opt: "set",
          type: "usb_node1",
          alternative_port: variables.alternative_port ? "" : null,
        },
      });
      return response.data.response[0].result;
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["usbNode1"] });
    },
  });
}
