import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_tabLayout/flash-node")({
  beforeLoad: () => {
    redirect({ to: "/nodes", replace: true, throw: true });
  },
});
