import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_tabLayout/about")({
  beforeLoad: () => {
    redirect({ to: "/settings", replace: true, throw: true });
  },
});
