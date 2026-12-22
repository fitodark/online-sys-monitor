import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Outlet, useNavigate } from "@tanstack/react-router";
import { type ChangeEvent, useEffect, useState } from "react";
import { api } from "../lib/api.ts";
import {
  applyTheme,
  isThemePref,
  readThemePref,
  type ThemePref,
  watchSystemTheme,
} from "../lib/theme.ts";
import { Button, cn, focusRing, Select } from "./ui.tsx";

/** The signed-in user; the authenticated layout's guard loads it before rendering. */
export const meQuery = queryOptions({
  queryKey: ["me"],
  queryFn: api.me,
  staleTime: 5 * 60_000,
  retry: false,
});

const navLink = cn(
  "rounded-lg px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors duration-150 ease-out hover:bg-surface-2 hover:text-foreground",
  focusRing,
);

function ThemeSelect() {
  const [pref, setPref] = useState<ThemePref>(readThemePref);

  // With "system", follow the OS while the page is open.
  useEffect(() => {
    if (pref !== "system") return;
    return watchSystemTheme(() => applyTheme("system"));
  }, [pref]);

  const onChange = (event: ChangeEvent<HTMLSelectElement>) => {
    const next = event.target.value;
    if (!isThemePref(next)) return;
    applyTheme(next);
    setPref(next);
  };

  return (
    <Select aria-label="Tema" value={pref} onChange={onChange} className="h-8 w-auto text-xs">
      <option value="light">Claro</option>
      <option value="dark">Oscuro</option>
      <option value="system">Sistema</option>
    </Select>
  );
}

export function AppShell() {
  const { data: me } = useQuery(meQuery);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [leaving, setLeaving] = useState(false);

  const logout = async () => {
    setLeaving(true);
    try {
      await api.logout();
    } catch {
      // The session may already be gone; leaving the page is what matters.
    } finally {
      queryClient.clear();
      await navigate({ to: "/login" });
    }
  };

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border bg-surface">
        <div className="mx-auto flex h-14 max-w-[1600px] items-center gap-4 px-4 sm:px-6">
          <Link to="/" className={cn("rounded-lg text-lg font-semibold", focusRing)}>
            MSL
          </Link>
          <nav aria-label="Principal" className="flex items-center gap-1">
            <Link
              to="/"
              className={navLink}
              activeOptions={{ exact: true }}
              activeProps={{ className: "bg-surface-2 text-foreground", "aria-current": "page" }}
            >
              Panel
            </Link>
            {me?.role === "admin" ? (
              <Link
                to="/admin/systems"
                className={navLink}
                activeProps={{ className: "bg-surface-2 text-foreground", "aria-current": "page" }}
              >
                Sistemas
              </Link>
            ) : null}
          </nav>
          <div className="ml-auto flex items-center gap-3">
            <ThemeSelect />
            {me === undefined ? null : (
              <span className="hidden text-sm text-muted-foreground sm:inline">
                {me.username}
                <span className="sr-only">
                  {" "}
                  ({me.role === "admin" ? "administrador" : "lector"})
                </span>
              </span>
            )}
            <Button variant="secondary" size="sm" onClick={logout} disabled={leaving}>
              Salir
            </Button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-[1600px] px-4 py-6 sm:px-6">
        <Outlet />
      </main>
    </div>
  );
}
