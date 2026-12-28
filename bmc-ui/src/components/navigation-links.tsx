import { Link, type LinkProps } from "@tanstack/react-router";
import { ArrowRightIcon } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { useTranslation } from "react-i18next";

import { useFlash } from "@/hooks/use-flash";
import { terminalNodes, usePermissions, visibleNodes } from "@/lib/api/users";
import { cn } from "@/lib/utils";

const navigationLinks = [
  { to: "/info", label: "navigation.info" },
  { to: "/nodes", label: "navigation.nodes" },
  { to: "/console", label: "hardware.console" },
  { to: "/switch", label: "hardware.switch" },
  { to: "/usb", label: "navigation.usb" },
  { to: "/settings", label: "settings.title" },
] as const;

interface FlashingLinkProps {
  isFlashing: boolean;
}

function MobileLink({
  to,
  children,
  onClick,
  isFlashing,
}: LinkProps &
  FlashingLinkProps & { onClick?: () => void; children: ReactNode }) {
  return (
    <Link
      to={to}
      className={cn(
        "mx-2 flex items-center justify-between text-lg font-medium text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-200",
        isFlashing && "animate-pulse duration-700"
      )}
      activeProps={{
        className: "text-neutral-900 dark:text-neutral-200",
      }}
      onClick={onClick}
    >
      {children}
      <ArrowRightIcon />
    </Link>
  );
}

function TabLink({ to, children, isFlashing }: LinkProps & FlashingLinkProps) {
  return (
    <Link
      to={to}
      viewTransition
      className={cn(
        "grow px-2 py-3.5 text-center text-sm font-semibold whitespace-nowrap hover:bg-white lg:px-3 lg:text-base dark:hover:bg-neutral-800",
        isFlashing && "animate-pulse duration-700"
      )}
      activeProps={{
        className:
          "border-t-2 border-neutral-300 bg-white outline-hidden dark:border-neutral-700 dark:bg-neutral-900 hover:bg-white dark:hover:bg-neutral-900",
      }}
    >
      {children}
    </Link>
  );
}

export default function NavigationLinks({
  isDesktop,
  onClick,
}: {
  isDesktop: boolean;
  onClick?: () => void;
}) {
  const { t } = useTranslation();
  const permissions = usePermissions();
  const { node_firmware } = permissions;
  const hasConsole = terminalNodes(permissions).length > 0;
  const hasNodes = visibleNodes(permissions).length > 0;
  const links = useMemo(
    () =>
      navigationLinks.filter(
        ({ to }) =>
          (to !== "/nodes" || hasNodes) &&
          (to !== "/console" || hasConsole) &&
          (to !== "/usb" || node_firmware)
      ),
    [hasNodes, hasConsole, node_firmware]
  );
  const { flashType, isFlashing } = useFlash();

  const renderLinks = useMemo(
    () =>
      links.map(({ to, label }) => {
        const isNodeFlashing =
          isFlashing && flashType === "node" && to === "/nodes";
        const isFirmwareFlashing =
          isFlashing && flashType === "firmware" && to === "/settings";

        return (
          <TabLink
            key={to}
            to={to}
            isFlashing={isNodeFlashing || isFirmwareFlashing}
          >
            {t(label)}
          </TabLink>
        );
      }),
    [isFlashing, flashType, t, links]
  );

  const renderMobileLinks = useMemo(
    () =>
      links.map(({ to, label }) => {
        const isNodeFlashing =
          isFlashing && flashType === "node" && to === "/nodes";
        const isFirmwareFlashing =
          isFlashing && flashType === "firmware" && to === "/settings";

        return (
          <MobileLink
            key={to}
            to={to}
            onClick={onClick}
            isFlashing={isNodeFlashing || isFirmwareFlashing}
          >
            {t(label)}
          </MobileLink>
        );
      }),
    [isFlashing, flashType, onClick, t, links]
  );

  if (isDesktop)
    return (
      <nav className="hidden flex-wrap justify-around bg-turing-bg md:flex dark:bg-turing-bg-dark">
        {renderLinks}
      </nav>
    );

  return <nav className="flex flex-col gap-5">{renderMobileLinks}</nav>;
}
