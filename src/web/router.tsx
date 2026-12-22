import type { QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  redirect,
} from "@tanstack/react-router";
import { AppShell, meQuery } from "./components/app-shell.tsx";
import { setUnauthorizedHandler } from "./lib/api.ts";
import { AdminSystemsPage } from "./pages/admin-systems.tsx";
import { DashboardPage } from "./pages/dashboard.tsx";
import { LoginPage } from "./pages/login.tsx";
import { SystemDetailPage } from "./pages/system-detail.tsx";

// Code-based routes: no router plugin and no generated route tree.
export type RouterContext = { queryClient: QueryClient };

const rootRoute = createRootRouteWithContext<RouterContext>()({ component: Outlet });

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  component: LoginPage,
});

/** Layout without a path: every child needs a session, or the user lands on /login. */
const authedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "authed",
  beforeLoad: async ({ context }) => {
    try {
      await context.queryClient.ensureQueryData(meQuery);
    } catch {
      throw redirect({ to: "/login" });
    }
  },
  component: AppShell,
});

const dashboardRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/",
  component: DashboardPage,
});

const systemDetailRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/systems/$systemId",
  component: function SystemDetailRoute() {
    const { systemId } = systemDetailRoute.useParams();
    // key: a new system id starts from a fresh page, not the previous one's state.
    return <SystemDetailPage key={systemId} systemId={systemId} />;
  },
});

/** The UI hides this page from viewers; the server checks the role again on every mutation. */
const adminSystemsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/admin/systems",
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (me.role !== "admin") throw redirect({ to: "/" });
  },
  component: AdminSystemsPage,
});

const routeTree = rootRoute.addChildren([
  loginRoute,
  authedRoute.addChildren([dashboardRoute, systemDetailRoute, adminSystemsRoute]),
]);

export function createAppRouter(queryClient: QueryClient) {
  const router = createRouter({ routeTree, context: { queryClient }, defaultPreload: "intent" });
  // A 401 anywhere means the session expired or was revoked: drop cached data and sign in again.
  setUnauthorizedHandler(() => {
    queryClient.clear();
    if (router.state.location.pathname !== "/login") void router.navigate({ to: "/login" });
  });
  return router;
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
