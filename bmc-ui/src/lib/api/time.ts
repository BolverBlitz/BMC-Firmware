import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useAxiosWithAuth } from "./_core";

export interface BmcTimeStatus {
  unix_time_ms: number;
  ntp_server: string | null;
}

const queryKey = ["bmcTime"] as const;
const path = "/bmc/time";

function sample(status: BmcTimeStatus) {
  if (!Number.isFinite(status?.unix_time_ms)) {
    throw new Error("Missing BMC clock sample");
  }
  return { ...status, receivedAt: performance.now() };
}

export function useBmcTime() {
  const api = useAxiosWithAuth();
  return useQuery({
    queryKey,
    queryFn: async ({ signal }) =>
      sample((await api.get<BmcTimeStatus>(path, { signal })).data),
    staleTime: 0,
    refetchInterval: 30_000,
    retry: false,
  });
}

export function useSaveNtpServer() {
  const api = useAxiosWithAuth();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (server: string) =>
      sample((await api.put<BmcTimeStatus>(path, { ntp_server: server })).data),
    onSuccess: async (data) => {
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, data);
    },
  });
}
