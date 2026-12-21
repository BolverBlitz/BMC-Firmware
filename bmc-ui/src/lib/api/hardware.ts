import { useQuery } from "@tanstack/react-query";

import { useAxiosWithAuth } from "./_core";

export interface Port {
  native: number;
  tags: number[];
}
export interface Profile {
  enabled: boolean;
  ports: Port[];
  bond?: "802.3ad" | "active-backup";
}
export interface SwitchStatus {
  links: { name: string; link: boolean; speed: number | null }[];
  editable: boolean;
  current: Profile | null;
  candidate: Profile | null;
  busy: boolean;
  seconds: number;
  id: string;
  failed: boolean;
  bonding?: boolean;
}

export function useSwitchAPI() {
  const api = useAxiosWithAuth();
  const status = useQuery({
    queryKey: ["switchStatus"],
    queryFn: async () => {
      const { data } = await api.get<SwitchStatus>("/bmc/switch", {
        timeout: 5000,
      });
      if (!Array.isArray(data.links) || data.links.length !== 6)
        throw Error("switch");
      return data;
    },
    refetchInterval: (q) => (q.state.data?.busy ? 1000 : 5000),
    retry: false,
  });
  return {
    status,
    trial: (base: Profile, next: Profile) =>
      api.post<SwitchStatus>(
        "/bmc/switch/trial",
        { base, next },
        { timeout: 8000 }
      ),
    decide: (id: string, keep: boolean) =>
      api.post("/bmc/switch/decide", { id, keep }, { timeout: 5000 }),
  };
}

export function serialSocket(node: number, token: string) {
  if (!Number.isInteger(node) || node < 0 || node > 3) throw RangeError("node");
  const url = new URL("/api/bmc/serial/ws", window.location.origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("node", String(node));
  return new WebSocket(url, ["tp2.serial.v1", "bearer." + token]);
}
