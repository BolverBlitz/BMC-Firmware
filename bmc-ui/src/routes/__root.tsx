import "@/globals.css";

import { createRootRouteWithContext, Outlet } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

import { type AuthContext } from "@/contexts/AuthContext";

const repo = "https://github.com/BolverBlitz/BMC-Firmware";
const revision = import.meta.env.VITE_FIRMWARE_COMMIT;

export interface RouterContext {
  auth: AuthContext;
}

const ReactQueryDevtools = import.meta.env.PROD
  ? () => null // Render nothing in production
  : lazy(() =>
      // Lazy load in development
      import("@tanstack/react-query-devtools").then((res) => ({
        default: res.ReactQueryDevtools,
      }))
    );

const TanStackRouterDevtools = import.meta.env.PROD
  ? () => null // Render nothing in production
  : lazy(() =>
      // Lazy load in development
      import("@tanstack/router-devtools").then((res) => ({
        default: res.TanStackRouterDevtools,
      }))
    );

export const Route = createRootRouteWithContext<RouterContext>()({
  component: () => {
    return (
      <>
        <div className="flex min-h-screen w-full flex-col justify-between bg-turing-bg text-neutral-900 antialiased transition-all dark:bg-turing-bg-dark dark:text-neutral-100">
          <Outlet />
          <footer className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 px-4 py-4 text-xs text-neutral-600 dark:text-neutral-400">
            <span className="uppercase">© Turing Machines Inc.</span>
            <a
              className="underline-offset-4 hover:underline"
              href={repo}
              target="_blank"
              rel="noopener noreferrer"
            >
              BolverBlitz/BMC-Firmware
            </a>
            {revision && (
              <a
                className="rounded bg-neutral-100 px-1.5 py-0.5 font-mono hover:underline dark:bg-neutral-800"
                href={`${repo}/commit/${revision}`}
                title={revision}
                target="_blank"
                rel="noopener noreferrer"
              >
                {revision.slice(0, 10)}
              </a>
            )}
          </footer>
        </div>
        <Suspense>
          <ReactQueryDevtools />
          <TanStackRouterDevtools initialIsOpen={false} />
        </Suspense>
      </>
    );
  },
});
