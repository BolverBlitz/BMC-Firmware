import { createLazyFileRoute, Navigate } from "@tanstack/react-router";
import { Power, PowerOff } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import ConfirmationModal from "@/components/ConfirmationModal";
import FlashNodeDialog from "@/components/FlashNodeDialog";
import NodesSkeleton from "@/components/skeletons/nodes";
import TabView from "@/components/TabView";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import {
  type NodeInfoResponse,
  useNodesTabData,
  usePowerTabData,
} from "@/lib/api/get";
import {
  type NodePayload,
  usePowerNodeMutation,
  useResetNodeMutation,
  useSetNodeInfoMutation,
} from "@/lib/api/set";
import { usePermissions, visibleNodes } from "@/lib/api/users";

export const Route = createLazyFileRoute("/_tabLayout/nodes")({
  component: NodesTab,
  pendingComponent: NodesSkeleton,
});

const POWER_CONFIRMATION_KEY = "skipNodeConfirmation";

function SkipConfirmationCheckbox({
  id,
  checked,
  label,
  onCheckedChange,
}: {
  id: string;
  checked: boolean;
  label: string;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center space-x-2 pt-4">
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={(value) => onCheckedChange(value === true)}
      />
      <label
        htmlFor={id}
        className="text-sm leading-none font-medium peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
      >
        {label}
      </label>
    </div>
  );
}

const NodeRow = (
  props: NodeInfoResponse & {
    nodeId: number;
    powerOn: boolean | null;
    permissions: ReturnType<typeof usePermissions>;
    editMode: boolean;
  }
) => {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { permissions, powerOn } = props;
  const [dialog, setDialog] = useState<"on" | "off" | "reset" | null>(null);
  const [skipConfirmation, setSkipConfirmation] = useState(
    localStorage.getItem(POWER_CONFIRMATION_KEY) === "true"
  );
  const [tempSkipConfirmation, setTempSkipConfirmation] = useState(false);

  const { mutate: mutatePowerNode, isPending: isPendingPower } =
    usePowerNodeMutation();
  const { mutate: mutateResetNode, isPending: isPendingReset } =
    useResetNodeMutation();
  const canControl =
    (permissions.node_power ||
      !!permissions.nodes?.[props.nodeId - 1]?.power) &&
    powerOn !== null &&
    !isPendingPower &&
    !isPendingReset;

  // A change from another client must not reverse the action being confirmed.
  if (
    dialog !== null &&
    (!canControl ||
      (dialog === "reset" && !permissions.node_power) ||
      powerOn !== (dialog !== "on"))
  ) {
    setDialog(null);
  }

  const togglePower = () => {
    if (!canControl) return;
    const turningOn = !powerOn;
    setDialog(null);
    mutatePowerNode(
      { nodeId: props.nodeId, powerOn: turningOn },
      {
        onSuccess: () => {
          toast({
            title: t("nodes.powerManagement"),
            description: turningOn
              ? t("nodes.nodeOn", { nodeId: props.nodeId })
              : t("nodes.nodeOff", { nodeId: props.nodeId }),
          });
          if (tempSkipConfirmation) {
            localStorage.setItem(POWER_CONFIRMATION_KEY, "true");
            setSkipConfirmation(true);
          }
        },
        onError: (e) => {
          toast({
            title: t("nodes.pmError"),
            description: e.message,
            variant: "destructive",
          });
        },
      }
    );
  };

  const handlePowerClick = () => {
    if (skipConfirmation) {
      togglePower();
    } else {
      setTempSkipConfirmation(false); // Reset temporary state
      setDialog(powerOn ? "off" : "on");
    }
  };

  const handleResetClick = () => {
    if (skipConfirmation) {
      resetNode();
    } else {
      setTempSkipConfirmation(false); // Reset temporary state
      setDialog("reset");
    }
  };

  const resetNode = () => {
    if (!permissions.node_power || !canControl || !powerOn) return;
    setDialog(null);
    mutateResetNode(props.nodeId - 1, {
      onSuccess: () => {
        toast({
          title: t("nodes.powerManagement"),
          description: t("nodes.nodeRestarted", { nodeId: props.nodeId }),
        });

        // Only update localStorage if the checkbox was checked
        if (tempSkipConfirmation) {
          localStorage.setItem(POWER_CONFIRMATION_KEY, "true");
          setSkipConfirmation(true);
        }
      },
      onError: (e) => {
        toast({
          title: t("nodes.pmError"),
          description: e.message,
          variant: "destructive",
        });
      },
    });
  };

  const handleCloseDialog = () => {
    setDialog(null);
    setTempSkipConfirmation(false);
  };

  return (
    <>
      <div className="border-b border-neutral-200 py-4 last:border-none dark:border-neutral-700">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center">
          <div className="flex items-center gap-4">
            {powerOn === null ? (
              <span className="text-sm text-neutral-500 dark:text-neutral-400">
                {t("nodes.powerUnknown", { nodeId: props.nodeId })}
              </span>
            ) : (
              <Switch
                name={`node-${props.nodeId}-power`}
                aria-label={t("nodes.ariaNodePowerToggle", {
                  nodeId: props.nodeId,
                })}
                disabled={!canControl}
                checked={powerOn}
                onCheckedChange={handlePowerClick}
                onIcon={<Power size={16} />}
                offIcon={<PowerOff size={16} />}
              />
            )}
            <Button
              type="button"
              variant="destructive"
              onClick={handleResetClick}
              disabled={!permissions.node_power || !canControl || !powerOn}
              isLoading={isPendingReset}
            >
              {t("nodes.restartButton")}
            </Button>
          </div>
          <div className="grid min-w-0 flex-1 grid-cols-2 gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <Input
              type="text"
              name={`node-${props.nodeId}-name`}
              label={t("nodes.nodeName")}
              defaultValue={
                props.name ?? t("nodes.node", { nodeId: props.nodeId })
              }
              disabled={!props.editMode}
              className="min-w-0"
            />
            <Input
              type="text"
              name={`node-${props.nodeId}-module-name`}
              label={t("nodes.moduleName")}
              defaultValue={
                props.module_name ??
                t("nodes.module", { moduleId: props.nodeId })
              }
              disabled={!props.editMode || !permissions.admin}
              className="min-w-0"
            />
          </div>
          {permissions.node_firmware && (
            <FlashNodeDialog nodeId={props.nodeId} />
          )}
        </div>
      </div>

      <ConfirmationModal
        isOpen={dialog === "on" || dialog === "off"}
        onClose={handleCloseDialog}
        title={t(
          powerOn ? "nodes.powerOffConfirmTitle" : "nodes.powerOnConfirmTitle",
          {
            nodeId: props.nodeId,
          }
        )}
        message={
          <>
            <p>
              {t(
                powerOn
                  ? "nodes.powerOffConfirmDescription"
                  : "nodes.powerOnConfirmDescription",
                {
                  nodeId: props.nodeId,
                }
              )}
            </p>
            <SkipConfirmationCheckbox
              id={`skip-confirmation-${props.nodeId}-power`}
              checked={tempSkipConfirmation}
              label={t("nodes.dontAskAgain")}
              onCheckedChange={setTempSkipConfirmation}
            />
          </>
        }
        onConfirm={togglePower}
      />

      <ConfirmationModal
        isOpen={dialog === "reset"}
        onClose={handleCloseDialog}
        title={t("nodes.resetConfirmTitle", { nodeId: props.nodeId })}
        message={
          <>
            <p>
              {t("nodes.resetConfirmDescription", { nodeId: props.nodeId })}
            </p>
            <SkipConfirmationCheckbox
              id={`skip-confirmation-${props.nodeId}-reset`}
              checked={tempSkipConfirmation}
              label={t("nodes.dontAskAgain")}
              onCheckedChange={setTempSkipConfirmation}
            />
          </>
        }
        onConfirm={resetNode}
      />
    </>
  );
};

function NodesTab() {
  const permissions = usePermissions();
  if (permissions.pending) return null;
  const allowed = visibleNodes(permissions);
  return allowed.length ? (
    <NodesContent
      key={allowed.join() + permissions.admin}
      allowed={allowed}
      permissions={permissions}
    />
  ) : (
    <Navigate to="/info" replace />
  );
}

function NodesContent({
  allowed,
  permissions,
}: {
  allowed: number[];
  permissions: ReturnType<typeof usePermissions>;
}) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const formRef = useRef<HTMLFormElement>(null);
  const [editMode, setEditMode] = useState(false);
  const { data } = useNodesTabData(allowed);
  const power = usePowerTabData();
  const { mutate, isPending } = useSetNodeInfoMutation();

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!editMode || isPending) return;
    const fields = e.currentTarget.elements;
    const changedText = (key: string) => {
      const field = fields.namedItem(key);
      return field instanceof HTMLInputElement &&
        field.value !== field.defaultValue
        ? field.value
        : undefined;
    };
    const nodeInfo: Record<string, NodePayload> = {};
    for (const i of allowed) {
      if (!data[i]) continue;
      const name = changedText(`node-${i + 1}-name`);
      const moduleName = permissions.admin
        ? changedText(`node-${i + 1}-module-name`)
        : undefined;
      if (name === undefined && moduleName === undefined) continue;
      nodeInfo[`Node${i + 1}`] = {
        ...(name !== undefined && { name }),
        ...(moduleName !== undefined && { module_name: moduleName }),
      };
    }
    if (!Object.keys(nodeInfo).length) {
      setEditMode(false);
      return;
    }

    mutate(nodeInfo, {
      onSuccess: () => {
        setEditMode(false);
        toast({
          title: t("nodes.saveButton"),
          description: t("nodes.persistSuccess"),
        });
      },
      onError: (e) => {
        toast({
          title: t("nodes.saveButton"),
          description: e.message,
          variant: "destructive",
        });
      },
    });
  };

  return (
    <TabView title={t("nodes.header")}>
      <form
        onSubmit={handleSubmit}
        ref={formRef}
        aria-label={t("nodes.header")}
      >
        {allowed.map((index) => {
          const node = data[index];
          return (
            node && (
              <NodeRow
                key={index}
                {...node}
                powerOn={power.isSuccess ? (power.data[index] ?? null) : null}
                permissions={permissions}
                nodeId={index + 1}
                editMode={editMode}
              />
            )
          );
        })}
        <div className="mt-6 flex justify-end gap-4">
          <Button
            type="button"
            variant="bw"
            onClick={() => {
              if (editMode) {
                formRef.current?.reset();
              }
              setEditMode(!editMode);
            }}
            disabled={isPending}
          >
            {editMode ? t("ui.cancel") : t("nodes.editButton")}
          </Button>
          <Button
            type="submit"
            isLoading={isPending}
            disabled={!editMode || isPending}
          >
            {t("nodes.saveButton")}
          </Button>
        </div>
      </form>
    </TabView>
  );
}
