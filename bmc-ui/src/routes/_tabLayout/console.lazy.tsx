import { createLazyFileRoute, Navigate } from "@tanstack/react-router";
import { TerminalSquare } from "lucide-react";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";

import { NodeConsole, type Status } from "@/components/NodeConsole";
import { useNodesTabData } from "@/lib/api/get";
import { terminalNodes, usePermissions } from "@/lib/api/users";
import { cn } from "@/lib/utils";

export const Route = createLazyFileRoute("/_tabLayout/console")({
  component: SerialConsole,
});

function SerialConsole() {
  const permissions = usePermissions();
  if (permissions.pending) return null;
  const allowed = terminalNodes(permissions);
  return allowed.length ? (
    <SerialConsoleContent
      key={allowed.join() + permissions.node_terminal}
      allowed={allowed}
      writable={permissions.node_terminal}
    />
  ) : (
    <Navigate to="/info" replace />
  );
}

function SerialConsoleContent({
  allowed,
  writable,
}: {
  allowed: number[];
  writable: boolean;
}) {
  const { t } = useTranslation();
  const { data: nodes } = useNodesTabData();
  const [node, select] = useState(allowed[0]);
  const [big, expand] = useState(false);
  const [statuses, setStatuses] = useState<Status[]>([
    "offline",
    "offline",
    "offline",
    "offline",
  ]);
  const changeStatus = useCallback((index: number, status: Status) => {
    setStatuses((current) =>
      current.map((old, i) => (i === index ? status : old))
    );
  }, []);
  return (
    <section
      className={cn(
        "flex min-w-0 flex-col gap-4",
        big &&
          "fixed inset-0 z-50 overflow-auto bg-white p-3 dark:bg-neutral-900"
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-xl font-semibold">
          <TerminalSquare size={22} />
          {t("hardware.serial")}
        </h2>
        <div className="flex flex-wrap gap-1 rounded-lg bg-neutral-100 p-1 dark:bg-neutral-800">
          {allowed.map((i) => (
            <button
              type="button"
              key={i}
              aria-pressed={i === node}
              onClick={() => select(i)}
              title={t(
                `hardware.${statuses[i] === "lost" ? "offline" : statuses[i]}` as const
              )}
              className={cn(
                "relative rounded-md px-3 py-2 text-sm font-semibold",
                i === node
                  ? "bg-neutral-900 text-white dark:bg-turing-btn dark:text-black"
                  : "hover:bg-neutral-200 dark:hover:bg-neutral-700"
              )}
            >
              Node {i + 1}
              {statuses[i] === "online" && (
                <span
                  aria-hidden="true"
                  className={cn(
                    "absolute top-1 right-1 size-1.5 rounded-full",
                    i === node
                      ? "bg-turing-btn dark:bg-emerald-800"
                      : "bg-emerald-600 dark:bg-turing-btn"
                  )}
                />
              )}
            </button>
          ))}
        </div>
      </div>
      {allowed.map((i) => (
        <NodeConsole
          key={i}
          node={i}
          visible={node === i}
          baud={nodes[i]?.uart_baud ?? "115200"}
          status={statuses[i]}
          readOnly={!writable}
          changeStatus={changeStatus}
          big={big}
          expand={expand}
        />
      ))}
    </section>
  );
}
