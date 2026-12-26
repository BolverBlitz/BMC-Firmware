import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useAxiosWithAuth } from "./_core";

type Count = number | null;
export interface Counters {
  name: string;
  rx_bytes: Count;
  tx_bytes: Count;
  rx_packets: Count;
  tx_packets: Count;
  rx_errors: Count;
  tx_errors: Count;
  rx_crc_errors: Count;
  rx_dropped: Count;
  tx_dropped: Count;
  collisions: Count;
  carrier_changes: Count;
}
export interface QosPort {
  name: string;
  ingress: number;
  egress: number;
  priority: number;
}
export interface QosState {
  supported: boolean;
  ports: QosPort[];
  pending: boolean;
  seconds: number;
  id: string;
}
interface Sample {
  history?: Record<string, Rate[]>;
  uptime: number;
  sample_ms?: number;
  ports: Counters[];
  bond: { mode: string; active: string; slaves: string[] };
}
interface Mac {
  port: string;
  mac: string;
  vlan: Count;
}
export type Rate = [Count, Count];
const trendSeconds = 60;
interface Reading extends Sample {
  trend?: Record<string, Rate[]>;
  history: Record<string, Rate[]>;
}
export function rate(old: Count, current: Count, seconds: number): Count {
  if (
    old == null ||
    current == null ||
    current < old ||
    seconds < 1 ||
    seconds > 30 ||
    !Number.isFinite(seconds)
  )
    return null;
  return ((current - old) * 8) / seconds / 1e6;
}
export function measure(data: Sample, before?: Reading): Reading {
  if (
    data.history &&
    data.ports.every((p) => Array.isArray(data.history?.[p.name]))
  ) {
    // Older daemons pick every other 500 ms sample, starting at the newest.
    // The alternate reply therefore describes a different set of past points.
    // Seed once, then append only newly elapsed seconds on the BMC clock.
    // Keep the unmodified last half-second for the numbers and the flow map.
    const trend: Record<string, Rate[]> = {};
    const elapsed = Math.floor(data.uptime) - Math.floor(before?.uptime ?? 0);
    for (const port of data.ports) {
      const key = port.name;
      const incoming = data.history[key].slice(-trendSeconds);
      const old = before?.trend?.[key];
      if (
        !before ||
        !old?.length ||
        data.uptime < before.uptime ||
        elapsed >= trendSeconds
      ) {
        trend[key] = incoming;
      } else if (elapsed === 0) {
        trend[key] = old;
      } else {
        // A shorter reply from an older BMC may follow a link transition.
        const fresh = incoming.slice(-elapsed);
        const gaps = Array.from(
          { length: elapsed - fresh.length },
          (): Rate => [null, null]
        );
        trend[key] = [...old, ...gaps, ...fresh].slice(-trendSeconds);
      }
    }
    return { ...data, history: data.history, trend };
  }
  // Compatibility with a BMC still running the on-demand counters endpoint.
  const history: Reading["history"] = {};
  for (const port of data.ports) {
    const old = before?.ports.find((p) => p.name === port.name);
    const delta = data.uptime - (before?.uptime ?? 0);
    if (!before || !old || delta < 0 || delta > 30) {
      history[port.name] = [];
      continue;
    }
    const previous = before.history[port.name] ?? [];
    if (delta === 0) {
      history[port.name] = previous;
      continue;
    }
    const latest: Rate =
      old.carrier_changes === port.carrier_changes
        ? [
            rate(old.rx_bytes, port.rx_bytes, delta),
            rate(old.tx_bytes, port.tx_bytes, delta),
          ]
        : [null, null];
    history[port.name] = [...previous.slice(-29), latest];
  }
  return { ...data, history };
}
export function usePortMetrics(enabled: boolean) {
  const api = useAxiosWithAuth();
  const client = useQueryClient();
  return useQuery({
    queryKey: ["portMetrics"],
    queryFn: async ({ signal }) => {
      const { data } = await api.get<Sample>("/bmc/switch/metrics", {
        timeout: 5000,
        signal,
      });
      if (
        !Array.isArray(data.ports) ||
        data.ports.length !== 6 ||
        !Number.isFinite(data.uptime) ||
        !data.bond
      )
        throw Error("metrics");
      return measure(data, client.getQueryData<Reading>(["portMetrics"]));
    },
    enabled,
    refetchInterval: (query) =>
      query.state.data?.sample_ms === 500 ? 500 : 1000,
    retry: false,
    gcTime: 0,
  });
}
export function useMacTable(enabled: boolean) {
  const api = useAxiosWithAuth();
  return useQuery({
    queryKey: ["switchMacs"],
    enabled,
    queryFn: async ({ signal }) => {
      const { data } = await api.get<{ entries: Mac[] }>("/bmc/switch/macs", {
        timeout: 6500,
        signal,
      });
      if (!Array.isArray(data.entries)) throw Error("macs");
      return data.entries;
    },
    refetchInterval: 20000,
    retry: false,
    gcTime: 0,
  });
}
export function useQos(enabled: boolean) {
  const api = useAxiosWithAuth();
  return useQuery({
    queryKey: ["switchQos"],
    enabled,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const { data } = await api.get<QosState>("/bmc/switch/qos", {
        timeout: 5000,
        signal,
      });
      if (!Array.isArray(data.ports) || typeof data.supported !== "boolean")
        throw Error("qos");
      return data;
    },
    refetchInterval: 3000,
  });
}
