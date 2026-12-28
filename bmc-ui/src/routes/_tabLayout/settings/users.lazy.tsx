import { createLazyFileRoute } from "@tanstack/react-router";
import { isAxiosError } from "axios";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";

import TabView from "@/components/TabView";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { errorText } from "@/lib/api/error-text";
import {
  type BmcUser,
  hasGlobalNodeAccess,
  nodeIndices,
  useUserMutation,
  useUsersQuery,
} from "@/lib/api/users";

export const Route = createLazyFileRoute("/_tabLayout/settings/users")({
  component: Users,
});

const accessKeys = [
  "node_firmware",
  "node_power",
  "node_terminal",
  "network",
] as const;

const nodeActions = [
  ["power", "node_power", "powerToggle"],
  ["terminal_read", "node_terminal", "terminalAccess"],
  ["network", "network", "nodePort"],
] as const;

type UserAction =
  | { kind: "create" }
  | { kind: "password" | "keys" | "delete" | "permissions"; user: BmcUser };

function Users() {
  const { t } = useTranslation();
  const { data: users, isPending, error, refetch } = useUsersQuery();
  const [action, setAction] = useState<UserAction | null>(null);
  const canManageKeys =
    users?.some((user) => Array.isArray(user.ssh_keys)) ?? false;

  return (
    <TabView title={t("settings.usersTitle")}>
      {isPending && <p role="status">{t("settings.usersLoading")}</p>}
      {error && (
        <div className="space-y-3">
          <p role="alert">
            {isAxiosError(error) && error.response?.status === 403
              ? t("settings.usersForbidden")
              : t("settings.usersUnavailable")}
          </p>
          <Button type="button" variant="bw" onClick={() => void refetch()}>
            {t("metrics.refresh")}
          </Button>
        </div>
      )}
      {!error && users && (
        <>
          <Button type="button" onClick={() => setAction({ kind: "create" })}>
            {t("settings.addUser")}
          </Button>
          <ul className="divide-y divide-neutral-200 border-y border-neutral-200 dark:divide-neutral-700 dark:border-neutral-700">
            {users.map((user) => (
              <li
                key={user.username}
                className="flex flex-wrap items-center justify-between gap-3 py-4"
              >
                <div>
                  <p className="font-semibold">{user.username}</p>
                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-neutral-600 dark:text-neutral-400">
                    {!user.password_enabled && (
                      <span>{t("settings.sshOnly")}</span>
                    )}
                    {user.ssh_keys && (
                      <span>
                        {t("settings.sshKeyCount", {
                          total: user.ssh_keys.length,
                        })}
                      </span>
                    )}
                  </div>
                </div>
                {user.can_edit && (
                  <div className="flex flex-wrap gap-2">
                    {user.can_delegate && !user.builtin && (
                      <Button
                        type="button"
                        variant="bw"
                        onClick={() => setAction({ kind: "permissions", user })}
                      >
                        {t("settings.permissions")}
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="bw"
                      onClick={() => setAction({ kind: "password", user })}
                    >
                      {t("settings.password")}
                    </Button>
                    {canManageKeys && (
                      <Button
                        type="button"
                        variant="bw"
                        onClick={() => setAction({ kind: "keys", user })}
                      >
                        {t("settings.sshKeys")}
                      </Button>
                    )}
                    {!user.builtin && (
                      <Button
                        type="button"
                        variant="destructive"
                        onClick={() => setAction({ kind: "delete", user })}
                      >
                        {t("settings.deleteUser")}
                      </Button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {action && (
        <UserDialog
          action={action}
          canManageKeys={canManageKeys}
          canDelegate={users?.some((user) => user.can_delegate) ?? false}
          onClose={() => setAction(null)}
        />
      )}
    </TabView>
  );
}

function UserDialog({
  action,
  canManageKeys,
  canDelegate,
  onClose,
}: {
  action: UserAction;
  canManageKeys: boolean;
  canDelegate: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const mutation = useUserMutation();
  const [error, setError] = useState("");
  const user = "user" in action ? action.user : undefined;
  const [globals, setGlobals] = useState(user?.permissions);
  const [sshOnly, setSshOnly] = useState(
    canManageKeys && !!user && !user.builtin && !user.password_enabled
  );
  const showPassword = action.kind === "create" || action.kind === "password";
  const showKeys =
    canManageKeys && (action.kind === "create" || action.kind === "keys");
  const deleting = action.kind === "delete";
  const title = {
    create: t("settings.addUser"),
    password: t("settings.password"),
    permissions: t("settings.permissions"),
    keys: t("settings.sshKeys"),
    delete: t("settings.deleteUser"),
  }[action.kind];

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => {
      const value = form.get(name);
      return typeof value === "string" ? value : "";
    };
    const username = user?.username ?? text("account-name").trim();
    const password = sshOnly ? undefined : text("account-password");
    const manage_users = canDelegate && form.has("manage-users");
    const nodes = nodeIndices.map((i) => ({
      power: canDelegate && form.has(`power-${i}`),
      terminal_read: canDelegate && form.has(`terminal_read-${i}`),
      network: canDelegate && form.has(`network-${i}`),
    }));
    const permissions = {
      ...(nodes.some((n) => n.power || n.terminal_read || n.network) && {
        nodes,
      }),
      node_firmware: canDelegate && form.has("node_firmware"),
      node_power: canDelegate && form.has("node_power"),
      node_terminal: canDelegate && form.has("node_terminal"),
      network: canDelegate && form.has("network"),
    };
    const ssh_keys = text("ssh-keys")
      .split(/\r?\n/)
      .map((key) => key.trim())
      .filter(Boolean);

    if (
      (showKeys && sshOnly && ssh_keys.length === 0) ||
      (action.kind === "password" && sshOnly && !user?.ssh_keys?.length)
    ) {
      setError(t("settings.keyRequired"));
      return;
    }

    setError("");
    const kind = action.kind;
    const change =
      kind === "create"
        ? { kind, username, password, ssh_keys, manage_users, permissions }
        : kind === "permissions"
          ? { kind, username, manage_users, permissions }
          : kind === "password"
            ? { kind, username, password }
            : kind === "keys"
              ? { kind, username, ssh_keys }
              : { kind, username };
    mutation.mutate(change, {
      onSuccess: () => {
        toast({ title: t("settings.saved") });
        onClose();
      },
      onError: (failure) => {
        setError(errorText(failure));
        mutation.reset();
      },
    });
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !mutation.isPending && onClose()}
    >
      <DialogContent className="max-h-[90dvh] w-[calc(100%_-_2rem)] overflow-y-auto rounded-xl">
        <DialogHeader>
          <DialogTitle>
            {user ? `${title} · ${user.username}` : title}
          </DialogTitle>
          <DialogDescription>
            {deleting
              ? t("settings.deleteDescription", { username: user?.username })
              : action.kind === "permissions"
                ? t("settings.manageUsersHelp")
                : showKeys
                  ? t("settings.keysDescription")
                  : t("settings.passwordDescription")}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={submit}>
          <fieldset className="space-y-4" disabled={mutation.isPending}>
            {action.kind === "create" && (
              <Input
                name="account-name"
                label={t("login.username")}
                autoCapitalize="none"
                spellCheck={false}
                pattern="[a-z][a-z0-9_\-]{0,31}"
                maxLength={32}
                required
              />
            )}
            {canDelegate &&
              (action.kind === "create" || action.kind === "permissions") && (
                <fieldset className="space-y-2">
                  {action.kind === "create" && (
                    <legend className="mb-1 text-sm font-semibold">
                      {t("settings.permissions")}
                    </legend>
                  )}
                  <h3 className="text-sm font-semibold">
                    {t("settings.globalPermissions")}
                  </h3>
                  <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
                    {accessKeys.map((key) => (
                      <div key={key}>
                        <label className="flex items-center gap-2 text-sm font-medium">
                          <input
                            type="checkbox"
                            name={key}
                            aria-describedby={key + "-help"}
                            checked={globals?.[key] ?? false}
                            onChange={(event) =>
                              setGlobals({
                                node_firmware: false,
                                node_power: false,
                                node_terminal: false,
                                network: false,
                                ...globals,
                                [key]: event.target.checked,
                              })
                            }
                          />
                          {t(`settings.${key}`)}
                        </label>
                        <p
                          id={key + "-help"}
                          className="mt-1 pl-5 text-xs text-neutral-600 dark:text-neutral-400"
                        >
                          {t(`settings.${key}Help`)}
                        </p>
                      </div>
                    ))}
                  </div>
                  <div className="border-y border-neutral-200 py-3 dark:border-neutral-700">
                    {globals && hasGlobalNodeAccess(globals) && (
                      <p role="status" className="mb-3 text-sm font-semibold">
                        {t("settings.allNodesVisible")}
                      </p>
                    )}
                    <table className="w-full text-center text-sm">
                      <caption className="mb-1 text-left font-semibold">
                        {t("settings.nodePermissions")}
                      </caption>
                      <thead>
                        <tr>
                          <th scope="col" className="text-left">
                            {t("navigation.nodes")}
                          </th>
                          {nodeIndices.map((i) => (
                            <th scope="col" key={i} className="w-10">
                              {i + 1}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {nodeActions.map(([key, global, label]) => (
                          <tr key={key}>
                            <th
                              scope="row"
                              className="py-1.5 text-left font-normal"
                            >
                              {t(`settings.${label}`)}
                            </th>
                            {nodeIndices.map((i) => (
                              <td key={i}>
                                <input
                                  type="checkbox"
                                  className="size-4 align-middle"
                                  name={`${key}-${i}`}
                                  aria-label={
                                    t("nodes.node", { nodeId: i + 1 }) +
                                    " · " +
                                    t(`settings.${label}`)
                                  }
                                  disabled={globals?.[global]}
                                  defaultChecked={
                                    user?.permissions?.nodes?.[i]?.[key] ??
                                    false
                                  }
                                />
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <p className="mt-1 text-xs text-neutral-600 dark:text-neutral-400">
                      {t("settings.nodePermissionsHelp")}
                    </p>
                  </div>
                  <label className="flex items-center gap-2 text-sm font-medium">
                    <input
                      type="checkbox"
                      name="manage-users"
                      defaultChecked={user?.manage_users ?? false}
                    />
                    {t("settings.manageUsers")}
                  </label>
                  {action.kind === "create" && (
                    <p className="text-sm text-neutral-600 dark:text-neutral-400">
                      {t("settings.manageUsersHelp")}
                    </p>
                  )}
                </fieldset>
              )}
            {canManageKeys && showPassword && !user?.builtin && (
              <label className="flex items-center gap-2 text-sm font-medium">
                <input
                  type="checkbox"
                  checked={sshOnly}
                  onChange={(event) => setSshOnly(event.currentTarget.checked)}
                />
                {t("settings.sshOnly")}
              </label>
            )}
            {showPassword && !sshOnly && (
              <Input
                name="account-password"
                label={t("settings.newPassword")}
                type="password"
                autoComplete="new-password"
                minLength={12}
                maxLength={128}
                required
              />
            )}
            {showKeys && (
              <label className="block space-y-2 text-sm font-medium">
                <span>{t("settings.sshKeys")}</span>
                <textarea
                  name="ssh-keys"
                  defaultValue={user?.ssh_keys?.join("\n")}
                  rows={5}
                  spellCheck={false}
                  autoCapitalize="none"
                  className="block w-full rounded-md border border-neutral-200 p-3 font-mono text-sm dark:border-neutral-700 dark:bg-neutral-900"
                />
              </label>
            )}
          </fieldset>
          {error && (
            <p role="alert" className="text-sm text-red-700 dark:text-red-300">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="bw"
              onClick={onClose}
              disabled={mutation.isPending}
            >
              {t("ui.cancel")}
            </Button>
            <Button
              type="submit"
              variant={deleting ? "destructive" : "turing-green"}
              disabled={mutation.isPending}
              isLoading={mutation.isPending}
            >
              {deleting ? title : t("settings.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
