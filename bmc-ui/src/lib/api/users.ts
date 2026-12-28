import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useAxiosWithAuth } from "./_core";

export interface NodePermissions {
  power: boolean;
  /** Existing API key for read/write access to this node's serial console. */
  terminal_read: boolean;
  network: boolean;
}

export const nodeIndices = [0, 1, 2, 3] as const;

export interface UserPermissions {
  /** Optional for existing accounts. Array order is Node 1 through Node 4. */
  nodes?: NodePermissions[];
  node_firmware: boolean;
  node_power: boolean;
  node_terminal: boolean;
  network: boolean;
}

export function canConfigurePort(rights: UserPermissions, port: number) {
  return (
    rights.network || (port >= 0 && port < 4 && !!rights.nodes?.[port]?.network)
  );
}

export function terminalNodes(rights: UserPermissions) {
  return nodeIndices.filter(
    (i) => rights.node_terminal || rights.nodes?.[i]?.terminal_read
  );
}

export function hasGlobalNodeAccess(rights: UserPermissions) {
  return rights.node_firmware || rights.node_power || rights.node_terminal;
}

// Keep hardware indices stable, including when only the last two slots are visible.
export function visibleNodes(rights: UserPermissions) {
  const all = hasGlobalNodeAccess(rights);
  return nodeIndices.filter(
    (i) => all || !!rights.nodes?.[i]?.power || rights.nodes?.[i]?.terminal_read
  );
}

export type CurrentPermissions = UserPermissions & { admin: boolean };

const noAccess: CurrentPermissions = {
  node_firmware: false,
  node_power: false,
  node_terminal: false,
  network: false,
  admin: false,
};

export function usePermissions() {
  const api = useAxiosWithAuth();
  const result = useQuery({
    queryKey: ["currentPermissions"],
    queryFn: async () =>
      (await api.get<CurrentPermissions>("/bmc/permissions")).data,
    retry: false,
    staleTime: 5000,
    refetchInterval: 15000,
    gcTime: 0,
  });
  return {
    ...(result.isSuccess ? result.data : noAccess),
    pending: result.isPending,
  };
}

export interface BmcUser {
  permissions: UserPermissions;
  username: string;
  builtin: boolean;
  manage_users: boolean;
  can_edit: boolean;
  can_delegate: boolean;
  password_enabled: boolean;
  /** null when the firmware uses stock sshd without managed keys. */
  ssh_keys: string[] | null;
}

type UserChange =
  | {
      kind: "create";
      permissions: UserPermissions;
      username: string;
      password?: string;
      ssh_keys: string[];
      manage_users: boolean;
    }
  | {
      kind: "permissions";
      username: string;
      manage_users: boolean;
      permissions: UserPermissions;
    }
  | { kind: "password"; username: string; password?: string }
  | { kind: "keys"; username: string; ssh_keys: string[] }
  | { kind: "delete"; username: string };

const queryKey = ["bmcUsers"] as const;
const usersPath = "/bmc/users";

export function useUsersQuery() {
  const api = useAxiosWithAuth();
  return useQuery({
    queryKey,
    queryFn: async () => (await api.get<BmcUser[]>(usersPath)).data,
    retry: false,
  });
}

export function useUserMutation() {
  const api = useAxiosWithAuth();
  const client = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: async ({ username, ...change }: UserChange) => {
      const path = `${usersPath}/${encodeURIComponent(username)}`;
      switch (change.kind) {
        case "create":
          await api.post(usersPath, {
            username,
            password: change.password,
            ssh_keys: change.ssh_keys,
            manage_users: change.manage_users,
            permissions: change.permissions,
          });
          break;
        case "permissions":
          await api.put(`${path}/permissions`, {
            manage_users: change.manage_users,
            permissions: change.permissions,
          });
          break;
        case "password":
          await api.put(
            `${path}/password`,
            change.password
              ? { mode: "password", password: change.password }
              : { mode: "ssh_only" }
          );
          break;
        case "keys":
          await api.put(`${path}/ssh-keys`, { ssh_keys: change.ssh_keys });
          break;
        case "delete":
          await api.delete(path);
          break;
      }
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey });
    },
  });
}
