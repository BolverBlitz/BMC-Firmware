import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_tabLayout/firmware-upgrade")({
  beforeLoad: () => {
    redirect({ to: "/settings/firmware", replace: true, throw: true });
  },
});
