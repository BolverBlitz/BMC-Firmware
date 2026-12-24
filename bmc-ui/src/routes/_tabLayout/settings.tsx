import { createFileRoute, Link, Outlet } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

const sections = [
  { to: "/settings", label: "settings.system" },
  { to: "/settings/users", label: "settings.users" },
  { to: "/settings/firmware", label: "navigation.firmwareUpgrade" },
] as const;

export const Route = createFileRoute("/_tabLayout/settings")({
  component: SettingsLayout,
});

function SettingsLayout() {
  const { t } = useTranslation();

  return (
    <>
      <nav
        aria-label={t("settings.title")}
        className="mb-8 flex flex-wrap gap-2 border-b border-neutral-200 pb-3 dark:border-neutral-700"
      >
        {sections.map(({ to, label }) => (
          <Link
            key={to}
            to={to}
            activeOptions={{ exact: true }}
            className="rounded-md px-3 py-2 text-sm font-semibold text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
            activeProps={{
              className:
                "bg-neutral-100 text-neutral-950 dark:bg-neutral-800 dark:text-white",
            }}
          >
            {t(label)}
          </Link>
        ))}
      </nav>
      <Outlet />
    </>
  );
}
