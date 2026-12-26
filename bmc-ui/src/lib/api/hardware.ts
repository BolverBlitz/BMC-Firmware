import { useQuery } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { useRef } from "react";

import { useAxiosWithAuth } from "./_core";

export interface Port {
  native: number;
  tags: number[];
}
export type LinkSpeed = 10 | 100 | 1000 | null;
export interface Profile {
  enabled: boolean;
  ports: Port[];
  bond?: "802.3ad" | "balance-xor" | "active-backup";
  /** Same order as links. Status omits all-auto. In a trial, omission keeps
   * the current speeds and six explicit nulls reset all ports to auto. */
  speeds?: LinkSpeed[];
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
  staticLag?: boolean;
  splitUplinks?: boolean;
  linkSpeeds?: boolean;
}

const reconnectMs = 8000;

export function switchDisconnected(error: unknown) {
  if (!isAxiosError(error) || error.code === "ERR_CANCELED") return false;
  return !error.response || [502, 503, 504].includes(error.response.status);
}

function changesSpeed(base: Profile, next: Profile) {
  return JSON.stringify(base.speeds) !== JSON.stringify(next.speeds);
}

/** The editor compares canonical status profiles, including after a lost
 * response. Only expand a reset when serializing the actual trial request. */
export function switchTrialBody(base: Profile, next: Profile) {
  if (base.speeds && !next.speeds) {
    return { base, next: { ...next, speeds: base.ports.map(() => null) } };
  }
  return { base, next };
}

export function useSwitchAPI() {
  const api = useAxiosWithAuth();
  const reconnectUntil = useRef(0);
  const status = useQuery({
    queryKey: ["switchStatus"],
    networkMode: "always",
    queryFn: async ({ signal }) => {
      const { data } = await api.get<SwitchStatus>("/bmc/switch", {
        signal,
        timeout: Date.now() < reconnectUntil.current ? 1500 : 5000,
      });
      if (!Array.isArray(data.links) || data.links.length !== 6)
        throw Error("switch");
      // The worker also restores the original speed on trial expiry.
      if (
        data.busy &&
        data.seconds > 0 &&
        data.seconds <= 2 &&
        data.current &&
        data.candidate &&
        changesSpeed(data.current, data.candidate)
      )
        reconnectUntil.current = Date.now() + reconnectMs;
      return data;
    },
    refetchInterval: (q) => (q.state.data?.busy ? 1000 : 5000),
    // The management link can drop while its PHY negotiates the new speed.
    // Retry only reads. A lost POST response does not imply the write failed.
    retry: (_, error) =>
      Date.now() < reconnectUntil.current && switchDisconnected(error),
    retryDelay: 1000,
  });
  return {
    status,
    trial: (base: Profile, next: Profile) => {
      if (changesSpeed(base, next))
        reconnectUntil.current = Date.now() + reconnectMs;
      return api.post<SwitchStatus>(
        "/bmc/switch/trial",
        switchTrialBody(base, next),
        { timeout: 8000 }
      );
    },
    decide: (id: string, keep: boolean) => {
      if (
        !keep &&
        status.data?.current &&
        status.data.candidate &&
        changesSpeed(status.data.current, status.data.candidate)
      )
        reconnectUntil.current = Date.now() + reconnectMs;
      return api.post("/bmc/switch/decide", { id, keep }, { timeout: 5000 });
    },
  };
}

export function serialSocket(node: number, token: string) {
  if (!Number.isInteger(node) || node < 0 || node > 3) throw RangeError("node");
  const url = new URL("/api/bmc/serial/ws", window.location.origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("node", String(node));
  return new WebSocket(url, ["tp2.serial.v1", "bearer." + token]);
}
